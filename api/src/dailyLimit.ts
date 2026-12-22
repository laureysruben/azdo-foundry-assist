import { toDayKey, type Counters } from './counters';

/** Counts one request for the user. A follow-up belongs to a request that was counted before. Resolves to false when today's limit is already reached. */
export type UseDailyLimit = (userId: string, limit: number, isFollowUp?: boolean) => Promise<boolean>;

interface DailyLimitOptions {
  readonly counters: Counters;
  /** Keeps separate limits apart in the same table. */
  readonly prefix?: string;
  readonly now?: () => Date;
}

/** Throws when storage fails, so that callers can refuse the request instead of losing the limit. */
export function createDailyLimit({ counters, prefix = '', now = () => new Date() }: DailyLimitOptions): UseDailyLimit {
  return (userId, limit) =>
    counters.add({ partitionKey: toDayKey(now()), rowKey: `${prefix}${userId}` }, { count: 1 }, ({ count = 0 }) => count < limit);
}

/** A follow-up costs no extra review. All calls together are limited too, because the caller itself says what is a follow-up. */
export function createReviewLimit(useReviews: UseDailyLimit, useCalls: UseDailyLimit, callsPerReview: number): UseDailyLimit {
  return async (userId, limit, isFollowUp = false) => (isFollowUp || (await useReviews(userId, limit))) && useCalls(userId, limit * callsPerReview);
}
