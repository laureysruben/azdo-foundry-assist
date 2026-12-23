import { createHash } from 'node:crypto';
import { GENERAL_RULES, MAX_EARLIER_LENGTH, SEVERITIES, type ReviewComment, type ReviewPlan, type ReviewRequest, type ReviewResult, SUMMARY_KEY } from '@assist/shared';
import type { AskReview } from './backend';
import { collectContext } from './context';
import { createExclusions, type IsExcluded } from '@assist/shared/files';
import { collectFiles, type ReviewedFile } from './files';
import { investigate } from './investigate';
import { createLookups } from './lookups';
import { defuse } from './markdown';
import type { OwnThread, PullRequestClient } from './pullRequest';
import type { Repository } from './repositories';
import { parseRules, RULES_PATH } from '@assist/shared/files';
import { asCode, describeReview, readMarker, startOutdated, toMarker } from './summary';

const MAX_KNOWN = 100;
const MAX_KNOWN_LENGTH = 2_000;
const MAX_TITLE_LENGTH = 1_000;
const MAX_DESCRIPTION_LENGTH = 10_000;
const MAX_EARLIER_FILES = 1_000;
const MAX_OUTDATED = 5;
const MAX_EVIDENCE = 5;
const MAX_EVIDENCE_LENGTH = 200;

interface ReviewOptions {
  readonly client: PullRequestClient;
  readonly getPlan: () => Promise<ReviewPlan>;
  readonly ask: AskReview;
  /** Finds the code that the pipeline checked out. */
  readonly findRepositories: (isExcluded: IsExcluded, sourceCommit: string, linked: ReviewPlan['linked']) => Promise<readonly Repository[]>;
  /** The newest commit when this run started, or empty. */
  readonly startCommit?: string;
  /** Someone asked for this review, so it also runs for drafts and for commits that were reviewed before. */
  readonly isRequested: boolean;
  readonly log: (message: string) => void;
}

export async function reviewPullRequest({ client, getPlan, ask, findRepositories, startCommit = '', isRequested: isStartedByHand, log }: ReviewOptions): Promise<void> {
  const [details, { mode, linked, instructions: generalInstructions }] = await Promise.all([client.getDetails(), getPlan()]);
  // In this mode the policy never starts by itself, so someone asked for this run.
  const isRequested = isStartedByHand || mode === 'request';
  if (details.isDraft && !isRequested) return log('This pull request is a draft, so it was not reviewed.');

  if (startCommit && startCommit !== details.sourceCommit && !isRequested) return log('There are newer commits. The run for those reviews this pull request.');

  const threads = await client.getOwnThreads();
  const summaryThread = threads.find(({ key, commentId }) => key === SUMMARY_KEY && commentId !== null);
  const marker = toMarker(details.sourceCommit);
  const reviewedCommit = readMarker(summaryThread?.content ?? '');
  if (reviewedCommit !== null && marker === toMarker(reviewedCommit) && !isRequested) return log('This commit was already reviewed.');
  if (reviewedCommit !== null && mode === 'first' && !isRequested) return log('This pull request was already reviewed. Use "Review with AI" on the pull request to review it again.');

  // From the target branch, so that a pull request cannot change the rules it is reviewed by.
  const rules = parseRules(await client.getFile(RULES_PATH, details.targetCommit));
  const isExcluded = createExclusions(rules);
  const { changes, others } = await findChanges(client, details, isRequested ? null : reviewedCommit);
  const { files, skipped } = await collectFiles(client, changes, isExcluded, details);
  if (files.length === 0) return log('There are no files to review.');

  const isFollowUp = others !== null;
  const repositories = await findRepositories(isExcluded, details.sourceCommit, linked);
  if (repositories.length === 0) log('The code of this pull request is not checked out, so only the changed lines are reviewed.');
  const missing = linked.filter(({ name }) => !repositories.some((repository) => repository.name === name));
  if (repositories.length > 0 && missing.length > 0) log(`These linked repositories are not checked out, so they were not searched: ${missing.map(({ name }) => name).join(', ')}. Check the pipeline file, the permissions of the build account, and .foundry-review.json in those repositories.`);
  // Also after an earlier review, because the summary is about the whole pull request.
  const alreadyChanged = (others ?? []).filter((path) => !isExcluded(path));
  const review: ReviewRequest = {
    title: details.title.slice(0, MAX_TITLE_LENGTH),
    description: details.description.slice(0, MAX_DESCRIPTION_LENGTH),
    generalInstructions,
    instructions: rules.instructions,
    files: files.map(({ change, diff }) => ({ path: change.path, diff: diff.text })),
    known: threads
      .filter((thread) => thread.path !== null && thread.content !== '')
      .slice(-MAX_KNOWN)
      .map(({ path, content }) => ({ path: path ?? '', message: content.slice(0, MAX_KNOWN_LENGTH) })),
    earlier: others && { summary: (summaryThread?.content ?? '').slice(0, MAX_EARLIER_LENGTH), files: alreadyChanged.slice(0, MAX_EARLIER_FILES) },
    context: await collectContext({ client, repositories, changedPaths: files.map(({ change }) => change.path), earlierPaths: alreadyChanged, isExcluded, targetCommit: details.targetCommit, log }),
  };
  const investigation = await investigate({
    ask,
    review,
    runLookup: repositories.length > 0 ? createLookups(repositories) : null,
    maxSteps: rules.maxLookups,
  });

  const comments = selectComments(investigation.result.comments, files, threads, rules.maxComments);
  for (const { file, line, text, key, ...comment } of comments) {
    await client.addComment(key, toMarkdown(comment), { change: file.change, line, length: text.length, iterationId: details.iterationId });
  }
  // Last, so that a run that stopped halfway is done again. Comments already placed are recognized by their key.
  const summary = describeReview({ investigation, outdated: selectOutdated(investigation.result.outdated, review, alreadyChanged, summaryThread?.content ?? ''), reviewed: files.length, skipped, added: comments.length, hasCode: repositories.length > 0, isFollowUp, marker });
  if (summaryThread?.commentId) await client.updateComment(summaryThread.id, summaryThread.commentId, summary);
  else await client.addSummary(SUMMARY_KEY, summary);
  const { lookups, inputTokens, outputTokens } = investigation;
  log(`Reviewed ${files.length} files, skipped ${skipped.length}, placed ${comments.length} new comments. ${lookups} lookups, ${inputTokens} tokens in, ${outputTokens} out.`);
}

/** After an earlier review, only the files that changed since then. */
async function findChanges(client: PullRequestClient, details: Awaited<ReturnType<PullRequestClient['getDetails']>>, reviewedCommit: string | null) {
  const changes = await client.getChanges(details.iterationId);
  const reviewed = reviewedCommit === null ? undefined : details.iterations.find(({ sourceCommit }) => sourceCommit.startsWith(reviewedCommit));
  if (!reviewed) return { changes, others: null };
  const recent = new Set((await client.getChanges(details.iterationId, reviewed.id)).map(({ path }) => path));
  return { changes: changes.filter(({ path }) => recent.has(path)), others: changes.map(({ path }) => path).filter((path) => !recent.has(path)) };
}

function toMarkdown({ severity, message, evidence }: Pick<ReviewComment, 'severity' | 'message' | 'evidence'>): string {
  const places = evidence.map((place) => place.trim()).filter(Boolean).slice(0, MAX_EVIDENCE).map((place) => asCode(place.slice(0, MAX_EVIDENCE_LENGTH)));
  return `**${severity}**: ${defuse(message)}${places.length > 0 ? `\n\nBased on: ${places.join(', ')}` : ''}`;
}

/** Keeps comments on lines that are in the diff and that have no comment from this task yet. */
function selectComments(comments: readonly ReviewComment[], files: readonly ReviewedFile[], threads: readonly OwnThread[], limit: number) {
  const used = new Set(threads.map(({ key }) => key));
  return comments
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

/** Only instructions that the model really got, because it can also make up a file. An earlier push may have updated a file already, which the model cannot see now. The review of that push could, so what it named stays. */
function selectOutdated(outdated: ReviewResult['outdated'], { generalInstructions, instructions, context }: ReviewRequest, alreadyChanged: readonly string[], lastSummary: string): ReviewResult['outdated'] {
  const sources = [...(generalInstructions.trim() ? [GENERAL_RULES] : []), ...(instructions.trim() ? [RULES_PATH] : []), ...context.conventions.map(({ path }) => path)].filter((source) => !alreadyChanged.includes(source) || lastSummary.includes(startOutdated(source)));
  const simplify = (source: string) => source.trim().replace(/^\//, '').toLowerCase();
  return outdated
    .flatMap(({ source, explanation }) => {
      const known = sources.find((candidate) => simplify(candidate) === simplify(source));
      return known && explanation.trim() ? [{ source: known, explanation }] : [];
    })
    .slice(0, MAX_OUTDATED);
}

// The text of the line instead of its number, because new commits move lines.
const keyOf = (path: string, text: string) => createHash('sha256').update(`${path}\n${text.trim()}`).digest('hex').slice(0, 32);
