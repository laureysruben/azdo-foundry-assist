import { z } from 'zod';

export const MAX_DIFF_LENGTH = 80_000;
export const MAX_REVIEW_FILES = 100;
const MAX_INSTRUCTIONS_LENGTH = 5_000;
const MAX_KNOWN_COMMENTS = 100;

export const SEVERITIES = ['high', 'medium', 'low'] as const;

export const reviewRequestSchema = z
  .object({
    title: z.string().max(1_000),
    description: z.string().max(10_000),
    instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH),
    files: z.array(z.object({ path: z.string().max(1_000), diff: z.string() })).min(1).max(MAX_REVIEW_FILES),
    /** What earlier runs already said, so the model does not repeat it in other words. */
    known: z.array(z.object({ path: z.string().max(1_000), message: z.string().max(2_000) })).max(MAX_KNOWN_COMMENTS),
  })
  .refine(({ files }) => files.reduce((sum, file) => sum + file.diff.length, 0) <= MAX_DIFF_LENGTH, 'too long');
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const reviewResultSchema = z.object({
  summary: z.string(),
  comments: z.array(z.object({ path: z.string(), line: z.number().int(), severity: z.enum(SEVERITIES), message: z.string() })),
});
export type ReviewResult = z.infer<typeof reviewResultSchema>;

/** The review settings file in the repository, always read from the target branch. */
export const reviewRulesSchema = z.strictObject({
  instructions: z.string().max(MAX_INSTRUCTIONS_LENGTH).default(''),
  exclude: z.array(z.string().min(1)).default([]),
  maxComments: z.number().int().min(0).max(30).default(10),
});
export type ReviewRules = z.infer<typeof reviewRulesSchema>;
