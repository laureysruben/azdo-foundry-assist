import { z } from 'zod';

export const TITLE_MAX_LENGTH = 255;
export const TEXT_MAX_LENGTH = 20_000;

/** The fields the assistant can read and suggest changes for. */
export const TEXT_FIELDS = ['title', 'description', 'reproSteps', 'acceptanceCriteria'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

const text = z.string().max(TEXT_MAX_LENGTH).default('');
export const workItemSchema = z
  .object({
    type: z.string().max(128).default(''),
    title: z.string().trim().min(1).max(TITLE_MAX_LENGTH),
    description: text,
    reproSteps: text,
    acceptanceCriteria: text,
  })
  .refine((item) => item.description.length + item.reproSteps.length + item.acceptanceCriteria.length <= TEXT_MAX_LENGTH, 'too long');
export type WorkItemText = z.infer<typeof workItemSchema>;

export const usageSchema = z.object({ inputTokens: z.number(), outputTokens: z.number() });
export type Usage = z.infer<typeof usageSchema>;

const list = z.array(z.string());

/** What the model must return per feature. No length limits: strict model output does not support them. */
export const RESULT_SCHEMAS = {
  summary: z.object({ summary: z.string(), decisions: list, openQuestions: list, actionItems: list }),
  improve: z.object({ changes: z.array(z.object({ field: z.enum(TEXT_FIELDS), text: z.string(), reason: z.string() })) }),
  criteria: z.object({ criteria: list }),
  children: z.object({ items: z.array(z.object({ title: z.string(), description: z.string(), acceptanceCriteria: list })) }),
  tests: z.object({
    testCases: z.array(z.object({ title: z.string(), steps: z.array(z.object({ action: z.string(), expected: z.string() })) })),
  }),
  gaps: z.object({ missingDependencies: list, edgeCases: list, openQuestions: list }),
} as const;

export type WorkItemFeature = keyof typeof RESULT_SCHEMAS;
export const WORK_ITEM_FEATURES = Object.keys(RESULT_SCHEMAS) as [WorkItemFeature, ...WorkItemFeature[]];
export type AssistResult<F extends WorkItemFeature> = z.infer<(typeof RESULT_SCHEMAS)[F]>;

export const assistRequestSchema = z.object({ feature: z.enum(WORK_ITEM_FEATURES), workItem: workItemSchema });

export interface AssistReply<F extends WorkItemFeature> {
  readonly result: AssistResult<F>;
  readonly usage: Usage | null;
}
