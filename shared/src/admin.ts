import { z } from 'zod';
import { WORK_ITEM_FEATURES } from './assist';
import { outcomeSchema } from './feedback';

/** What the backend can do. Each feature can use its own model and is counted separately. */
export const FEATURES = [...WORK_ITEM_FEATURES, 'review'] as const;
export const featureSchema = z.enum(FEATURES);
export type Feature = z.infer<typeof featureSchema>;

export const USAGE_DAYS = 30;

export const statusResponseSchema = z.object({
  organization: z.string(),
  models: z.array(z.object({ deployment: z.string(), features: z.array(z.string()), ok: z.boolean() })),
});
export type StatusResponse = z.infer<typeof statusResponseSchema>;

const placeUsageSchema = z.object({
  projectId: z.string(),
  /** Null for help with work items. */
  repositoryId: z.string().nullable(),
  requests: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  estimatedCost: z.number().nullable(),
});

export const usageResponseSchema = z.object({
  days: z.number(),
  outcomes: z.array(outcomeSchema).default([]),
  /** All tokens since the start of the calendar month (UTC), and how many are allowed. */
  month: z.object({ tokens: z.number(), limit: z.number() }),
  /** Only for organization administrators, because it names projects that others cannot see. */
  places: z.array(placeUsageSchema).default([]),
  rows: z.array(
    z.object({
      feature: z.string(),
      deployment: z.string(),
      requests: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      /** Null when no price is configured for the deployment. */
      estimatedCost: z.number().nullable(),
    }),
  ),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;
