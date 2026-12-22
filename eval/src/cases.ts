import { RESULT_SCHEMAS, reviewRequestSchema, reviewResultSchema, workItemSchema, WORK_ITEM_FEATURES } from '@assist/shared';
import { z } from 'zod';
import type { AskModel } from '../../api/src/foundry';
import { buildPrompt } from '../../api/src/prompt';
import { buildReviewPrompt } from '../../api/src/review';

const TIMEOUT_MS = 120_000;

const expectSchema = z.strictObject({
  /** Regular expressions, not case-sensitive. The answer must match all of these... */
  include: z.array(z.string()).default([]),
  /** ...and none of these. */
  exclude: z.array(z.string()).default([]),
  minItems: z.number().int().optional(),
  maxItems: z.number().int().optional(),
  /** Places where a review must comment, within one line. */
  commentOn: z.array(z.object({ path: z.string(), line: z.number().int() })).default([]),
});
export const caseSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workItem'), name: z.string(), feature: z.enum(WORK_ITEM_FEATURES), workItem: workItemSchema, /** To compare answers with and without a product profile. */ profile: z.string().default(''), expect: expectSchema }),
  z.strictObject({ kind: z.literal('review'), name: z.string(), review: reviewRequestSchema, expect: expectSchema }),
]);
export type EvaluationCase = z.infer<typeof caseSchema>;

export interface CaseResult {
  readonly name: string;
  readonly problems: readonly string[];
  readonly answer: unknown;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Asks the model with the same prompts as the backend, and checks the answer against fixed rules. */
export async function runCase(testCase: EvaluationCase, ask: AskModel): Promise<CaseResult> {
  const isReview = testCase.kind === 'review';
  const prompt = isReview ? buildReviewPrompt({ mode: 'finish', review: testCase.review, steps: [], findings: [] }) : buildPrompt(testCase.feature, testCase.workItem, { context: { profile: testCase.profile, related: [] } });
  const schema: z.ZodType = isReview ? reviewResultSchema : RESULT_SCHEMAS[testCase.feature];
  try {
    const { text, truncated, usage } = await ask(prompt, AbortSignal.timeout(TIMEOUT_MS));
    const tokens = { inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 };
    if (truncated) return { name: testCase.name, problems: ['The answer was cut off'], answer: text, ...tokens };
    const answer = schema.parse(JSON.parse(text));
    return { name: testCase.name, problems: check(answer, testCase.expect), answer, ...tokens };
  } catch (error) {
    const problem = error instanceof Error ? error.message : 'Unknown error';
    return { name: testCase.name, problems: [`No usable answer: ${problem}`], answer: null, inputTokens: 0, outputTokens: 0 };
  }
}

function check(answer: unknown, expected: z.infer<typeof expectSchema>): string[] {
  // Without the reasons for a change: a fact that is only mentioned there is still lost from the work item.
  const text = JSON.stringify(answer, (key, value: unknown) => (key === 'reason' ? undefined : value));
  const matches = (pattern: string) => new RegExp(pattern, 'i').test(text);
  const items = countItems(answer);
  const comments = reviewResultSchema.safeParse(answer).data?.comments ?? [];
  return [
    ...expected.include.filter((pattern) => !matches(pattern)).map((pattern) => `Does not mention: ${pattern}`),
    ...expected.exclude.filter(matches).map((pattern) => `Should not mention: ${pattern}`),
    ...(expected.minItems !== undefined && items < expected.minItems ? [`${items} items, expected at least ${expected.minItems}`] : []),
    ...(expected.maxItems !== undefined && items > expected.maxItems ? [`${items} items, expected at most ${expected.maxItems}`] : []),
    ...expected.commentOn
      .filter(({ path, line }) => !comments.some((comment) => comment.path === path && Math.abs(comment.line - line) <= 1))
      .map(({ path, line }) => `No comment on ${path}:${line}`),
  ];
}

/** Everything the answer lists: acceptance criteria, child items, comments and so on. */
const countItems = (answer: unknown): number =>
  Object.values(answer as Record<string, unknown>).reduce<number>((sum, value) => sum + (Array.isArray(value) ? value.length : 0), 0);
