import { z } from 'zod';
import { WORK_ITEM_FEATURES } from './assist';

const count = z.number().int().min(0).max(100).default(0);

/** Counts only. Holds no text and nothing about who used the suggestions. */
export const feedbackSchema = z.object({ feature: z.enum(WORK_ITEM_FEATURES), shown: count, accepted: count, edited: count });
export type Feedback = z.input<typeof feedbackSchema>;

export const outcomeSchema = z.object({ feature: z.string(), shown: z.number(), accepted: z.number(), edited: z.number() });
export type Outcome = z.infer<typeof outcomeSchema>;
