import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_REPOSITORIES } from '@assist/shared';
import type { Environment } from './environment';
import { createExclusions, type IsExcluded } from '@assist/shared/files';
import { createGit, readBlob, type Git } from './git';
import { parseRules, RULES_PATH } from '@assist/shared/files';

const MAX_FILE_BYTES = 300_000;
const MAX_FOLDERS = 150;
const MAX_FOLDERS_LENGTH = 6_000;
const FOLDER_DEPTH = 3;

/** A checked-out repository that the model can look into. */
export interface Repository {
  readonly name: string;
  readonly git: Git;
  readonly commit: string;
  readonly isExcluded: IsExcluded;
}

/**
 * Finds the repositories that the pipeline checked out, the one with the pull request first.
 * With one repository the code is in the folder itself; with several, each has its own folder.
 * Returns nothing when the pipeline did not check out the code of this pull request.
 */
export async function findRepositories(environment: Pick<Environment, 'sourcesDirectory' | 'repositoryName'>, isExcluded: IsExcluded, sourceCommit: string): Promise<readonly Repository[]> {
  const found = await openRepositories(environment, isExcluded);
  // An agent can still have the code of an earlier run.
  return found[0] && (await holdsCommit(found[0], sourceCommit)) ? found : [];
}

/** The checked-out commit is the commit itself, or merges it into the target branch. */
async function holdsCommit({ git, commit }: Repository, sourceCommit: string): Promise<boolean> {
  if (commit === sourceCommit) return true;
  const { output } = await git('cat-file', 'commit', commit); // also names the parents that were not fetched
  const [header = ''] = output.toString('utf8').split('\n\n');
  return header.split('\n').includes(`parent ${sourceCommit}`);
}

async function openRepositories({ sourcesDirectory, repositoryName }: Pick<Environment, 'sourcesDirectory' | 'repositoryName'>, isExcluded: IsExcluded): Promise<readonly Repository[]> {
  const hasGit = (directory: string) => existsSync(join(directory, '.git'));
  if (!sourcesDirectory || !existsSync(sourcesDirectory)) return [];
  if (hasGit(sourcesDirectory)) return [await openRepository(repositoryName, sourcesDirectory, isExcluded)];

  const isSelf = (name: string) => name.toLowerCase() === repositoryName.toLowerCase();
  const names = readdirSync(sourcesDirectory).filter((name) => hasGit(join(sourcesDirectory, name)));
  const self = names.find(isSelf);
  if (!self) return [];
  const others = names.filter((name) => name !== self).sort().slice(0, MAX_REPOSITORIES - 1);
  return Promise.all([self, ...others].map((name) => openRepository(name, join(sourcesDirectory, name), name === self ? isExcluded : null)));
}

/** Without exclusions of its own, a repository uses the rules it holds itself. */
export async function openRepository(name: string, directory: string, isExcluded: IsExcluded | null, commit = 'HEAD'): Promise<Repository> {
  const git = createGit(directory);
  const { code, output } = await git('rev-parse', '--verify', `${commit}^{commit}`);
  if (code !== 0) throw new Error(`The code of ${name} could not be read.`);
  const id = output.toString('utf8').trim();
  return { name, git, commit: id, isExcluded: isExcluded ?? createExclusions(parseRules(await readBlob(git, id, RULES_PATH.slice(1), MAX_FILE_BYTES))) };
}

/** The first levels of folders with the number of files in each, so the model knows where to look. */
export async function describeFolders({ git, commit, isExcluded }: Repository): Promise<string> {
  const { code, output } = await git('ls-tree', '-r', '-z', '--name-only', commit);
  if (code !== 0) return '';
  const counts = new Map<string, number>();
  for (const path of output.toString('utf8').split('\0')) {
    if (!path || isExcluded(path)) continue;
    const folder = path.split('/').slice(0, -1).slice(0, FOLDER_DEPTH).join('/') || '.';
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const lines = [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([folder, count]) => `${folder} (${count})`);
  const shown = lines.length > MAX_FOLDERS ? [...lines.slice(0, MAX_FOLDERS), `and ${lines.length - MAX_FOLDERS} more folders`] : lines;
  return shown.join('\n').slice(0, MAX_FOLDERS_LENGTH);
}
