import { reviewRulesSchema, type ReviewRules } from '@assist/shared';

export const RULES_PATH = '/.foundry-review.json';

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
