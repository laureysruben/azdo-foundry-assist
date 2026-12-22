import { createHash } from 'node:crypto';
import { MAX_DIFF_LENGTH, MAX_REVIEW_FILES, reviewRulesSchema, SEVERITIES, type ReviewResult, type ReviewRules } from '@assist/shared';
import picomatch from 'picomatch';
import type { AskForReview } from './backend';
import { createDiff, type FileDiff } from './diff';
import { defuse } from './markdown';
import { SUMMARY_KEY, type Change, type OwnThread, type PullRequestClient } from './pullRequest';

export const RULES_PATH = '/.foundry-review.json';
const MAX_KNOWN = 100;
const MAX_KNOWN_LENGTH = 2_000;
const MAX_TITLE_LENGTH = 1_000;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_LISTED_FILES = 20;
const PARALLEL_FILES = 5;

/** Never sent to the model: generated files, and files that often hold secrets. */
const ALWAYS_EXCLUDED = [
  '**/{package-lock.json,yarn.lock,pnpm-lock.yaml,packages.lock.json,*.lock}', '**/{dist,node_modules,bin,obj}/**', '**/*.{min.js,min.css,map,snap,svg}',
  '**/{.env,.env.*,.npmrc,local.settings.json,id_rsa*,id_ed25519*,*.pem,*.key,*.p8,*.pfx,*.p12,*.jks,*.keystore,*.tfstate,*.tfstate.*,*.tfvars}',
];

interface ReviewedFile {
  readonly change: Change;
  readonly diff: FileDiff;
}
interface ReviewOptions {
  readonly client: PullRequestClient;
  readonly askForReview: AskForReview;
  readonly log: (message: string) => void;
}

export async function reviewPullRequest({ client, askForReview, log }: ReviewOptions): Promise<void> {
  const details = await client.getDetails();
  if (details.isDraft) return log('This pull request is a draft, so it was not reviewed.');

  const threads = await client.getOwnThreads();
  const summaryThread = threads.find(({ key, commentId }) => key === SUMMARY_KEY && commentId !== null);
  const marker = `Reviewed commit ${details.sourceCommit.slice(0, 12)}`;
  if (summaryThread?.content.includes(marker)) return log('This commit was already reviewed.');

  // From the target branch, so that a pull request cannot change the rules it is reviewed by.
  const rules = parseRules(await client.getFile(RULES_PATH, details.targetCommit));
  const changes = await client.getChanges(details.iterationId);
  const { files, skipped } = await collectFiles(client, changes, rules, details);
  if (files.length === 0) return log('There are no files to review.');

  const result = await askForReview({
    title: details.title.slice(0, MAX_TITLE_LENGTH),
    description: details.description.slice(0, MAX_DESCRIPTION_LENGTH),
    instructions: rules.instructions,
    files: files.map(({ change, diff }) => ({ path: change.path, diff: diff.text })),
    known: threads
      .filter((thread) => thread.path !== null && thread.content !== '')
      .slice(-MAX_KNOWN)
      .map(({ path, content }) => ({ path: path ?? '', message: content.slice(0, MAX_KNOWN_LENGTH) })),
  });

  const comments = selectComments(result, files, threads, rules.maxComments);
  for (const { key, message, severity, file, line, text } of comments) {
    await client.addComment(key, `**${severity}**: ${defuse(message)}`, { change: file.change, line, length: text.length, iterationId: details.iterationId });
  }
  // Last, so that a run that stopped halfway is done again. Comments already placed are recognized by their key.
  const summary = describe(result.summary, files.length, skipped, comments.length, marker);
  if (summaryThread?.commentId) await client.updateComment(summaryThread.id, summaryThread.commentId, summary);
  else await client.addSummary(SUMMARY_KEY, summary);
  log(`Reviewed ${files.length} files, skipped ${skipped.length}, placed ${comments.length} new comments.`);
}

/** Broken rules stop the review: guessing could send files that the team meant to exclude. */
export function parseRules(content: string | null | undefined): ReviewRules {
  if (content === undefined) return reviewRulesSchema.parse({});
  if (content === null) throw new Error(`${RULES_PATH} on the target branch is not UTF-8 text, so nothing was reviewed.`);
  try {
    return reviewRulesSchema.parse(JSON.parse(content.replace(/^\uFEFF/, '')));
  } catch (error) {
    throw new Error(`${RULES_PATH} on the target branch is not valid, so nothing was reviewed.`, { cause: error });
  }
}

/** "/secrets/" also means everything in that folder. */
function toPatterns(entry: string): string[] {
  const pattern = entry.replace(/^\/|\/$/g, '');
  return [pattern, `${pattern}/**`];
}

async function collectFiles(client: PullRequestClient, changes: readonly Change[], rules: ReviewRules, commits: { sourceCommit: string; baseCommit: string }) {
  const isExcluded = picomatch([...ALWAYS_EXCLUDED, ...rules.exclude.flatMap(toPatterns)], { dot: true, nocase: true });
  // A renamed file counts as excluded under either name.
  const allowed = changes.filter(({ path, originalPath }) => !isExcluded(path.slice(1)) && !isExcluded(originalPath.replace(/^\//, '')));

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

async function loadDiff(client: PullRequestClient, change: Change, { sourceCommit, baseCommit }: { sourceCommit: string; baseCommit: string }) {
  const [before, after] = await Promise.all([
    change.isNew ? '' : client.getFile(change.originalPath, baseCommit),
    client.getFile(change.path, sourceCommit),
  ]);
  return before == null || after == null ? null : createDiff(before, after);
}

/** Keeps comments on lines that are in the diff and that have no comment from this task yet. */
function selectComments(result: ReviewResult, files: readonly ReviewedFile[], threads: readonly OwnThread[], limit: number) {
  const used = new Set(threads.map(({ key }) => key));
  return result.comments
    .flatMap((comment) => {
      const file = files.find(({ change }) => change.path === comment.path);
      const text = file?.diff.lines.get(comment.line);
      if (!file || text === undefined || comment.message.trim() === '') return [];
      return [{ ...comment, file, text, key: keyOf(comment.path, text) }];
    })
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
    .filter(({ key }) => !used.has(key) && used.add(key))
    .slice(0, limit);
}

// The text of the line instead of its number, because new commits move lines.
const keyOf = (path: string, text: string) => createHash('sha256').update(`${path}\n${text.trim()}`).digest('hex').slice(0, 32);

function describe(summary: string, reviewed: number, skipped: readonly string[], added: number, marker: string): string {
  const listed = skipped.slice(0, MAX_LISTED_FILES).map((path) => `- \`${path.replace(/[`\p{Cc}]/gu, '')}\``);
  const more = skipped.length > MAX_LISTED_FILES ? [`- and ${skipped.length - MAX_LISTED_FILES} more`] : [];
  return [
    '**AI review**',
    defuse(summary),
    `${reviewed} files reviewed, ${added} new comments. AI-generated: check before relying on it.`,
    ...(skipped.length > 0 ? [`Not reviewed, because they are too large or not text:\n${[...listed, ...more].join('\n')}`] : []),
    marker,
  ].join('\n\n');
}
