import { toDayKey, type Counters } from './counters';

/** Counts one request for the user. Resolves to false when today's limit is already reached. */
export type UseDailyLimit = (userId: string) => Promise<boolean>;

interface DailyLimitOptions {
  readonly counters: Counters;
  readonly limit: number;
  readonly now?: () => Date;
}

/** Throws when storage fails, so that callers can refuse the request instead of losing the limit. */
export function createDailyLimit({ counters, limit, now = () => new Date() }: DailyLimitOptions): UseDailyLimit {
  return (userId) =>
    counters.add({ partitionKey: toDayKey(now()), rowKey: userId }, { count: 1 }, ({ count = 0 }) => count < limit);
}
