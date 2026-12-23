import type { ReviewResult } from '@assist/shared';
import type { Investigation } from './investigate';
import { defuse } from './markdown';

const MAX_LISTED_FILES = 20;
const COVERED: Readonly<Record<ReviewResult['criteria'][number]['covered'], string>> = { yes: 'Covered', no: 'Not covered', unclear: 'Unclear' };

interface SummaryOptions {
  readonly investigation: Investigation;
  readonly outdated: ReviewResult['outdated'];
  readonly reviewed: number;
  readonly skipped: readonly string[];
  readonly added: number;
  /** True when the model could look into the code around the change. */
  readonly hasCode: boolean;
  readonly isFollowUp: boolean;
  readonly marker: string;
}

export const toMarker = (commit: string): string => `Reviewed commit ${commit.slice(0, 12)}`;
/** The commit of the last finished review. */
export const readMarker = (summary: string): string | null => /Reviewed commit ([0-9a-z]{1,12})\s*$/.exec(summary)?.[1] ?? null;

export function describeReview({ investigation, outdated, reviewed, skipped, added, hasCode, isFollowUp, marker }: SummaryOptions): string {
  const { result, lookups, inputTokens, outputTokens, stoppedEarly } = investigation;
  const listed = skipped.slice(0, MAX_LISTED_FILES).map((path) => `- ${asCode(path)}`);
  const more = skipped.length > MAX_LISTED_FILES ? [`- and ${skipped.length - MAX_LISTED_FILES} more`] : [];
  const criteria = result.criteria.map(({ criterion, covered, explanation }) => `- **${COVERED[covered]}**: ${oneLine(criterion)} (${oneLine(explanation)})`);
  return [
    '**AI review**',
    defuse(result.summary),
    ...(criteria.length > 0 ? [`Acceptance criteria:\n${criteria.join('\n')}`] : []),
    ...(outdated.length > 0 ? [`Instructions that this change can make out of date:\n${outdated.map(({ source, explanation }) => `${startOutdated(source)}${oneLine(explanation)}`).join('\n')}`] : []),
    `${reviewed} files reviewed${isFollowUp ? ' that changed since the last review' : ''}, ${added} new comments. AI-generated: check before relying on it.`,
    ...(hasCode ? [] : ['Only the changed lines were reviewed, because the code of this pull request is not checked out.']),
    ...(stoppedEarly ? ['The review reached its limit, so it did not look at everything it wanted to.'] : []),
    ...(skipped.length > 0 ? [`Not reviewed, because they are too large or not text:\n${[...listed, ...more].join('\n')}`] : []),
    `${lookups} lookups in the code, ${(inputTokens + outputTokens).toLocaleString('en-US')} tokens.`,
    marker,
  ].join('\n\n');
}

/** How a line about outdated instructions starts, so that the next review can find it. */
export const startOutdated = (source: string): string => `- ${asCode(source)}: `;
export const asCode = (text: string): string => `\`${text.replace(/[`\p{Cc}]/gu, '')}\``;
const oneLine = (text: string): string => defuse(text.replace(/\s+/g, ' ').trim());
