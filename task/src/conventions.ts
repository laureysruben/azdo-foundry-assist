import { MAX_CONVENTIONS, type ReviewContext } from '@assist/shared';
import { createMatcher, type IsExcluded } from '@assist/shared/files';
import type { PullRequestClient } from './pullRequest';

type Convention = ReviewContext['conventions'][number];

/** These say how to work here, for people or for any AI tool. */
const FOLDER_FILES = ['AGENTS.md', 'CLAUDE.md'];
const COPILOT_FILE = '/.github/copilot-instructions.md';
/** Copilot reads these files only for the paths that their "applyTo" names. */
const COPILOT_FOLDER = '/.github/instructions';
const COPILOT_ENDING = '.instructions.md';
/** Less specific, so these get the room that is left. */
const GENERAL_FILES = ['/CONTRIBUTING.md', '/README.md'];

const APPLY_TO = 'applyTo:';
const LIST_ITEM = /^\s*-\s+/;
/** An item, a comment or an empty line. */
const IN_LIST = /^\s*(?:-\s|#|$)/;
/** So that a large change does not flood Azure DevOps with requests. */
const READS_AT_ONCE = 10;
const MAX_LENGTH = 6_000;
/** Goes along with every question to the model, so this counts for the cost. */
const MAX_TOTAL_LENGTH = 30_000;
const MAX_FOLDERS = 50;
const MAX_COPILOT_FILES = 100;

export interface ConventionOptions {
  readonly client: Pick<PullRequestClient, 'getFile' | 'listFiles'>;
  readonly changedPaths: readonly string[];
  /** Changed files that an earlier review handled. Their instructions get the room that is left. */
  readonly earlierPaths: readonly string[];
  readonly isExcluded: IsExcluded;
  readonly targetCommit: string;
  readonly log: (message: string) => void;
}

/** What the team wrote down about how it works, from the target branch, so that a pull request cannot change its own rules. */
export async function collectConventions(options: ConventionOptions): Promise<readonly Convention[]> {
  const { changedPaths, earlierPaths, log } = options;
  const current = foldersOf(changedPaths);
  const folders = [...new Set([...current, ...foldersOf(earlierPaths)])];
  if (folders.length > MAX_FOLDERS) log(`Instruction files were only looked for in ${MAX_FOLDERS} of the ${folders.length} folders with changes.`);
  const inFolder = (folder: string) => FOLDER_FILES.map((name) => `${folder}/${name}`);
  const files = await readFiles(options, [...inFolder(''), COPILOT_FILE, ...folders.slice(0, MAX_FOLDERS).flatMap(inFolder)]);
  const copilot = await readCopilotFiles(options);
  const general = await readFiles(options, GENERAL_FILES);

  const isCurrent = ({ path }: Convention) => scopeOf(path) === '' || current.includes(scopeOf(path));
  const forCurrent = copilot.filter(({ patterns }) => changedPaths.some(createMatcher(patterns)));
  const forEarlier = copilot.filter((file) => !forCurrent.includes(file) && earlierPaths.some(createMatcher(file.patterns)));
  const unique = withoutCopies([...files.filter(isCurrent), ...forCurrent, ...general, ...files.filter((file) => !isCurrent(file)), ...forEarlier].map(({ path, text }) => ({ path, text })));
  const taken = takeFitting(unique);
  const left = unique.map(({ path }) => path).filter((path) => !taken.some((file) => file.path === path));
  if (left.length > 0) log(`There was no room for these instruction files: ${left.join(', ')}`);
  return taken;
}

type ReadOptions = Pick<ConventionOptions, 'client' | 'isExcluded' | 'targetCommit' | 'log'>;

async function readFiles({ client, isExcluded, targetCommit }: ReadOptions, paths: readonly string[]): Promise<readonly Convention[]> {
  const allowed = paths.filter((path) => !isExcluded(path));
  const found: Convention[] = [];
  for (let start = 0; start < allowed.length; start += READS_AT_ONCE) {
    const texts = await Promise.all(allowed.slice(start, start + READS_AT_ONCE).map(async (path) => ({ path, text: await client.getFile(path, targetCommit) })));
    found.push(...texts.flatMap(({ path, text }) => (text?.trim() ? [{ path, text }] : [])));
  }
  return found;
}

/** The files with a usable "applyTo". */
async function readCopilotFiles(options: ReadOptions): Promise<readonly (Convention & { readonly patterns: readonly string[] })[]> {
  const { client, isExcluded, targetCommit, log } = options;
  const paths = await client.listFiles(COPILOT_FOLDER, targetCommit).catch((error: unknown) => {
    log(`The files in ${COPILOT_FOLDER} could not be listed, so they were left out. ${error instanceof Error ? error.message : ''}`);
    return [];
  });
  const usable = paths.filter((path) => path.endsWith(COPILOT_ENDING) && !isExcluded(path));
  if (usable.length > MAX_COPILOT_FILES) log(`Only the first ${MAX_COPILOT_FILES} files in ${COPILOT_FOLDER} were read.`);
  const files = await readFiles(options, usable.slice(0, MAX_COPILOT_FILES));
  return files.flatMap((file) => {
    const patterns = readApplyTo(file.text);
    try {
      createMatcher(patterns);
      return [{ ...file, patterns }];
    } catch {
      log(`The "applyTo" in ${file.path} is not valid, so this file was left out.`);
      return [];
    }
  });
}

/** The folders above the changed files, those with the most changes first. */
function foldersOf(paths: readonly string[]): readonly string[] {
  const folders = paths.flatMap((path) => {
    const parts = path.split('/').slice(1, -1);
    return parts.map((_part, index) => `/${parts.slice(0, index + 1).join('/')}`);
  });
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a).map(([folder]) => folder);
}

/** Reads "applyTo", one text or a list, between the "---" lines at the start. Without it, Copilot does not use the file by itself either. */
function readApplyTo(text: string): readonly string[] {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const lines = header.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(APPLY_TO));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !IN_LIST.test(line));
  const items = rest.slice(0, end === -1 ? rest.length : end).filter((line) => LIST_ITEM.test(line)).map((line) => line.replace(LIST_ITEM, ''));
  return [lines[start]!.slice(APPLY_TO.length), ...items]
    .map((value) => value.replace(/\s#.*$/, '').trim().replace(/^\[(.*)\]$/, '$1'))
    .flatMap((value) => value.split(/,(?![^{]*\})/)) // not at the commas in "*.{ts,tsx}"
    .map((pattern) => pattern.trim().replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
}

/** Teams often keep the same text in AGENTS.md and CLAUDE.md. A copy next to or above it says enough, but not one in another folder. */
const withoutCopies = (files: readonly Convention[]): readonly Convention[] =>
  files.filter(({ path, text }, index) => !files.slice(0, index).some((other) => other.text.trim() === text.trim() && `${scopeOf(path)}/`.startsWith(`${scopeOf(other.path)}/`)));

/** The folder that a file counts for. */
const scopeOf = (path: string): string => (path.startsWith('/.github/') ? '' : path.slice(0, path.lastIndexOf('/')));

/** Leaves out a file that does not fit, instead of sending a few words of it. */
function takeFitting(files: readonly Convention[]): readonly Convention[] {
  return files.reduce<readonly Convention[]>((taken, { path, text }) => {
    const room = MAX_TOTAL_LENGTH - taken.reduce((sum, file) => sum + file.text.length, 0);
    const part = text.slice(0, MAX_LENGTH);
    return taken.length < MAX_CONVENTIONS && part.length <= room ? [...taken, { path, text: part }] : taken;
  }, []);
}
