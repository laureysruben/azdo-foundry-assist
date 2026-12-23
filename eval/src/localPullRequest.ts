import { MAX_REVIEW_FILES, SUMMARY_KEY } from '@assist/shared';
import { readBlob, type Git } from '../../task/src/git';
import type { Change, PullRequestClient } from '../../task/src/pullRequest';

const MAX_FILE_BYTES = 300_000;

export interface LocalReview {
  readonly client: PullRequestClient;
  /** What would have been posted. */
  readonly posted: { place: string; text: string }[];
}

/** Acts like a pull request, but reads two commits of a local clone and posts nothing. */
export async function createLocalPullRequest(git: Git, base: string, head: string): Promise<LocalReview> {
  const run = async (...parameters: string[]): Promise<string> => {
    const { code, output } = await git(...parameters);
    if (code !== 0) throw new Error(`Git could not run "${parameters.join(' ')}". Check the commits.`);
    return output.toString('utf8');
  };
  const resolve = async (name: string) => (await run('rev-parse', '--verify', '--end-of-options', `${name}^{commit}`)).trim();
  const [targetCommit, sourceCommit] = await Promise.all([resolve(base), resolve(head)]);
  const baseCommit = (await run('merge-base', targetCommit, sourceCommit)).trim();
  const [title = '', ...description] = (await run('log', '-1', '--format=%B', sourceCommit)).split('\n');
  const changes = parseChanges(await run('diff', '--name-status', '-z', '-M', '--diff-filter=d', baseCommit, sourceCommit));
  const posted: { place: string; text: string }[] = [];
  const refuse = async (): Promise<never> => { throw new Error('Not possible for a local review.'); };

  const client: PullRequestClient = {
    getDetails: async () => ({ title, description: description.join('\n').trim(), isDraft: false, targetCommit, sourceCommit, baseCommit, iterationId: 1, iterations: [{ id: 1, sourceCommit }] }),
    getChanges: async () => changes,
    getFile: (path, commit) => readBlob(git, commit, path.replace(/^\//, ''), MAX_FILE_BYTES),
    listFiles: async (folder, commit) => (await run('ls-tree', '-r', '-z', '--name-only', commit, '--', `${folder.replace(/^\//, '')}/`)).split('\0').filter(Boolean).map((path) => `/${path}`),
    getWorkItems: async () => [],
    getOwnThreads: async () => [],
    addComment: async (_key, text, { change, line }) => { posted.push({ place: `${change.path}:${line}`, text }); },
    addSummary: async (_key, text) => { posted.push({ place: SUMMARY_KEY, text }); },
    updateComment: refuse,
  };
  return { client, posted };
}

/** Reads "M\0path\0" and "R100\0old\0new\0". */
export function parseChanges(output: string): Change[] {
  const parts = output.split('\0').filter(Boolean);
  const changes: Change[] = [];
  for (let index = 0; index < parts.length && changes.length < MAX_REVIEW_FILES * 10; ) {
    const kind = parts[index++] ?? '';
    const originalPath = parts[index++] ?? '';
    const path = /^[RC]/.test(kind) ? (parts[index++] ?? '') : originalPath;
    changes.push({ path: `/${path}`, originalPath: `/${originalPath}`, isNew: kind === 'A', trackingId: 0 });
  }
  return changes;
}
