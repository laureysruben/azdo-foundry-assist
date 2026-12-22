import { MAX_DIFF_LENGTH, MAX_REVIEW_FILES } from '@assist/shared';
import { createDiff, type FileDiff } from './diff';
import type { IsExcluded } from '@assist/shared/files';
import type { Change, PullRequestClient } from './pullRequest';

const PARALLEL_FILES = 5;

export interface ReviewedFile {
  readonly change: Change;
  readonly diff: FileDiff;
}
interface Commits {
  readonly sourceCommit: string;
  readonly baseCommit: string;
}

/** Reads the changed files until the review is full. The rest is listed as skipped. */
export async function collectFiles(client: Pick<PullRequestClient, 'getFile'>, changes: readonly Change[], isExcluded: IsExcluded, commits: Commits) {
  // A renamed file counts as excluded under either name.
  const allowed = changes.filter(({ path, originalPath }) => !isExcluded(path) && !isExcluded(originalPath));
  const files: ReviewedFile[] = [];
  const skipped: string[] = [];
  let length = 0;
  for (let start = 0; start < allowed.length; start += PARALLEL_FILES) {
    const batch = allowed.slice(start, start + PARALLEL_FILES);
    if (files.length >= MAX_REVIEW_FILES || length >= MAX_DIFF_LENGTH) {
      skipped.push(...batch.map(({ path }) => path));
      continue;
    }
    const diffs = await Promise.all(batch.map((change) => loadDiff(client, change, commits)));
    batch.forEach((change, index) => {
      const diff = diffs[index];
      if (diff?.text === '') return; // for example a rename without changes
      if (!diff || files.length >= MAX_REVIEW_FILES || length + diff.text.length > MAX_DIFF_LENGTH) {
        skipped.push(change.path);
        return;
      }
      files.push({ change, diff });
      length += diff.text.length;
    });
  }
  return { files, skipped };
}

async function loadDiff(client: Pick<PullRequestClient, 'getFile'>, change: Change, { sourceCommit, baseCommit }: Commits) {
  const [before, after] = await Promise.all([
    change.isNew ? '' : client.getFile(change.originalPath, baseCommit),
    client.getFile(change.path, sourceCommit),
  ]);
  return before == null || after == null ? null : createDiff(before, after);
}
