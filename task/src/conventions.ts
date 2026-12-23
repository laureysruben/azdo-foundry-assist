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
const MAX_LENGTH = 6_000;
/** Goes along with every question to the model, so this counts for the cost. */
const MAX_TOTAL_LENGTH = 30_000;
const MAX_FOLDERS = 50;
const MAX_COPILOT_FILES = 100;

export interface ConventionOptions {
  readonly client: Pick<PullRequestClient, 'getFile' | 'listFiles'>;
  readonly changedPaths: readonly string[];
  readonly isExcluded: IsExcluded;
  readonly targetCommit: string;
  readonly log: (message: string) => void;
}

/** What the team wrote down about how it works, from the target branch, so that a pull request cannot change its own rules. */
export async function collectConventions({ client, changedPaths, isExcluded, targetCommit, log }: ConventionOptions): Promise<readonly Convention[]> {
  const read = async (paths: readonly string[]): Promise<readonly Convention[]> => {
    const files = await Promise.all(paths.filter((path) => !isExcluded(path)).map(async (path) => ({ path, text: await client.getFile(path, targetCommit) })));
    return files.flatMap(({ path, text }) => (text?.trim() ? [{ path, text }] : []));
  };
  const readCopilotFiles = async (): Promise<readonly Convention[]> => {
    const paths = await client.listFiles(COPILOT_FOLDER, targetCommit).catch((error: unknown) => {
      log(`The files in ${COPILOT_FOLDER} could not be listed, so they were left out. ${error instanceof Error ? error.message : ''}`);
      return [];
    });
    const usable = paths.filter((path) => path.endsWith(COPILOT_ENDING) && !isExcluded(path));
    if (usable.length > MAX_COPILOT_FILES) log(`Only the first ${MAX_COPILOT_FILES} files in ${COPILOT_FOLDER} were read.`);
    const files = await read(usable.slice(0, MAX_COPILOT_FILES));
    return files.filter(({ path, text }) => {
      try {
        return appliesTo(text, changedPaths);
      } catch {
        log(`The "applyTo" in ${path} is not valid, so this file was left out.`);
        return false;
      }
    });
  };
  const folders = foldersOf(changedPaths);
  if (folders.length > MAX_FOLDERS) log(`Instruction files were only looked for in the ${MAX_FOLDERS} folders with the most changes.`);
  const inFolder = (folder: string) => FOLDER_FILES.map((name) => `${folder}/${name}`);
  const [specific, copilot, general] = await Promise.all([
    read([...inFolder(''), COPILOT_FILE, ...folders.slice(0, MAX_FOLDERS).flatMap(inFolder)]),
    readCopilotFiles(),
    read(GENERAL_FILES),
  ]);
  const unique = withoutCopies([...specific, ...copilot, ...general]);
  const taken = takeFitting(unique);
  const left = unique.slice(taken.length).map(({ path }) => path);
  if (left.length > 0) log(`There was no room for these instruction files: ${left.join(', ')}`);
  return taken;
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
function appliesTo(text: string, paths: readonly string[]): boolean {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const lines = header.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(APPLY_TO));
  if (start === -1) return false;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !LIST_ITEM.test(line));
  const values = [lines[start]!.slice(APPLY_TO.length), ...rest.slice(0, end === -1 ? rest.length : end).map((line) => line.replace(LIST_ITEM, ''))];
  const patterns = values.map((value) => value.trim().replace(/^(["'])(.*)\1$/, '$2'))
    .flatMap((value) => value.split(/,(?![^{]*\})/)) // not at the commas in "*.{ts,tsx}"
    .map((pattern) => pattern.trim()).filter(Boolean);
  return patterns.length > 0 && paths.some(createMatcher(patterns));
}

/** Teams often keep the same text in AGENTS.md and CLAUDE.md. A copy next to or above it says enough, but not one in another folder. */
const withoutCopies = (files: readonly Convention[]): readonly Convention[] =>
  files.filter(({ path, text }, index) => !files.slice(0, index).some((other) => other.text.trim() === text.trim() && `${scopeOf(path)}/`.startsWith(`${scopeOf(other.path)}/`)));

/** The folder that a file counts for. */
const scopeOf = (path: string): string => (path.startsWith('/.github/') ? '' : path.slice(0, path.lastIndexOf('/')));

function takeFitting(files: readonly Convention[]): readonly Convention[] {
  return files.slice(0, MAX_CONVENTIONS).reduce<readonly Convention[]>((taken, { path, text }) => {
    const room = MAX_TOTAL_LENGTH - taken.reduce((sum, file) => sum + file.text.length, 0);
    return room > 0 ? [...taken, { path, text: text.slice(0, Math.min(MAX_LENGTH, room)) }] : taken;
  }, []);
}
