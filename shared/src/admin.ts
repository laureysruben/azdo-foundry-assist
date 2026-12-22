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

export const usageResponseSchema = z.object({
  days: z.number(),
  outcomes: z.array(outcomeSchema).default([]),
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
