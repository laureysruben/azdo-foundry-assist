import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { linkedFolder, MAX_LINKED, type ReviewPlan } from '@assist/shared';
import type { Environment } from './environment';
import { createExclusions, type IsExcluded } from '@assist/shared/files';
import { createGit, readBlob, type Git } from './git';
import { parseRules, RULES_PATH } from '@assist/shared/files';

const MAX_FILE_BYTES = 300_000;
const MAX_FOLDERS = 150;
const MAX_FOLDERS_LENGTH = 6_000;
const FOLDER_DEPTH = 3;
const MAX_ABOUT_LENGTH = 200;
const MAX_LINKED_FOLDERS_LENGTH = 500;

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
 * An agent can still have folders of earlier runs, so only linked repositories are used.
 * Returns nothing when the pipeline did not check out the code of this pull request.
 */
export async function findRepositories(environment: Pick<Environment, 'sourcesDirectory' | 'repositoryName'>, isExcluded: IsExcluded, sourceCommit: string, linked: ReviewPlan['linked']): Promise<readonly Repository[]> {
  const found = await openRepositories(environment, isExcluded, linked);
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

async function openRepositories({ sourcesDirectory, repositoryName }: Pick<Environment, 'sourcesDirectory' | 'repositoryName'>, isExcluded: IsExcluded, linked: ReviewPlan['linked']): Promise<readonly Repository[]> {
  const hasGit = (directory: string) => existsSync(join(directory, '.git'));
  if (!sourcesDirectory || !existsSync(sourcesDirectory)) return [];
  if (hasGit(sourcesDirectory)) return [await openRepository(repositoryName, sourcesDirectory, isExcluded)];

  const isSelf = (name: string) => name.toLowerCase() === repositoryName.toLowerCase();
  const names = readdirSync(sourcesDirectory).filter((name) => hasGit(join(sourcesDirectory, name)));
  const self = names.find(isSelf);
  if (!self) return [];
  const others = await Promise.all(linked.slice(0, MAX_LINKED).map(async ({ id, name }) => {
    // The setup names the folder after the ID. In a file made by hand it has the name of the repository.
    const folder = names.find((candidate) => candidate === linkedFolder(id)) ?? names.find((candidate) => candidate !== self && candidate.toLowerCase() === name.toLowerCase());
    // Without code when its checkout failed. The rest can still be reviewed.
    return folder ? openRepository(name, join(sourcesDirectory, folder), null).catch(() => null) : null;
  }));
  return [await openRepository(self, join(sourcesDirectory, self), isExcluded), ...others.filter((repository) => repository !== null)];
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
export async function describeFolders({ git, commit, isExcluded }: Repository, depth = FOLDER_DEPTH): Promise<string> {
  const { code, output } = await git('ls-tree', '-r', '-z', '--name-only', commit);
  if (code !== 0) return '';
  const counts = new Map<string, number>();
  for (const path of output.toString('utf8').split('\0')) {
    if (!path || isExcluded(path)) continue;
    const folder = path.split('/').slice(0, -1).slice(0, depth).join('/') || '.';
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const lines = [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([folder, count]) => `${folder} (${count})`);
  const shown = lines.length > MAX_FOLDERS ? [...lines.slice(0, MAX_FOLDERS), `and ${lines.length - MAX_FOLDERS} more folders`] : lines;
  return shown.join('\n').slice(0, MAX_FOLDERS_LENGTH);
}

/** One line about a linked repository and its top folders, because this goes along with every question. */
export async function describeLinked(repository: Repository): Promise<string> {
  const { git, commit, isExcluded } = repository;
  const [readme, folders] = await Promise.all([isExcluded('README.md') ? null : readBlob(git, commit, 'README.md', MAX_FILE_BYTES), describeFolders(repository, 1)]);
  const about = (readme ?? '').split(/\r?\n/).map((line) => line.trim()).find((line) => /^\p{L}/u.test(line)) ?? '';
  return `${about.slice(0, MAX_ABOUT_LENGTH)}\n${folders.slice(0, MAX_LINKED_FOLDERS_LENGTH)}`.trim();
}
