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

const MAX_LENGTH = 6_000;
/** Goes along with every question to the model, so this counts for the cost. */
const MAX_TOTAL_LENGTH = 30_000;
const MAX_FOLDERS = 20;
const MAX_COPILOT_FILES = 20;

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
    const files = await read(paths.filter((path) => path.endsWith(COPILOT_ENDING)).slice(0, MAX_COPILOT_FILES));
    return files.filter(({ text }) => appliesTo(text, changedPaths));
  };
  const inFolder = (folder: string) => FOLDER_FILES.map((name) => `${folder}/${name}`);
  const [specific, copilot, general] = await Promise.all([
    read([...inFolder(''), COPILOT_FILE, ...foldersOf(changedPaths).flatMap(inFolder)]),
    readCopilotFiles(),
    read(GENERAL_FILES),
  ]);
  return takeFitting([...specific, ...copilot, ...general]);
}

/** The folders above the changed files, those with the most changes first. */
function foldersOf(paths: readonly string[]): readonly string[] {
  const folders = paths.flatMap((path) => {
    const parts = path.split('/').slice(1, -1);
    return parts.map((_part, index) => `/${parts.slice(0, index + 1).join('/')}`);
  });
  const counts = new Map<string, number>();
  for (const folder of folders) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  return [...counts].sort(([, a], [, b]) => b - a).slice(0, MAX_FOLDERS).map(([folder]) => folder);
}

/** Reads the "applyTo" line between the "---" lines at the start. Without it, Copilot does not use the file by itself either. */
function appliesTo(text: string, paths: readonly string[]): boolean {
  const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const value = /^applyTo:(.*)$/m.exec(header)?.[1]?.trim().replace(/^(["'])(.*)\1$/, '$2') ?? '';
  const patterns = value.split(/,(?![^{]*\})/).map((pattern) => pattern.trim()).filter(Boolean); // not at the commas in "*.{ts,tsx}"
  return patterns.length > 0 && paths.some(createMatcher(patterns));
}

/** Without copies: teams often keep the same text in AGENTS.md and CLAUDE.md. */
function takeFitting(files: readonly Convention[]): readonly Convention[] {
  const unique = files.filter(({ text }, index) => files.findIndex((other) => other.text.trim() === text.trim()) === index);
  return unique.slice(0, MAX_CONVENTIONS).reduce<readonly Convention[]>((taken, { path, text }) => {
    const room = MAX_TOTAL_LENGTH - taken.reduce((sum, file) => sum + file.text.length, 0);
    return room > 0 ? [...taken, { path, text: text.slice(0, Math.min(MAX_LENGTH, room)) }] : taken;
  }, []);
}
