import { USAGE_DAYS, type Usage, type UsageResponse } from '@assist/shared';
import { toDayKey, type Counters } from './counters';
import { describeError, type Log } from './http';

const KEY_SEPARATOR = '|';
const RECORD_TIMEOUT_MS = 3_000;
const DAY_MS = 86_400_000;
const TOKENS_PER_PRICE_UNIT = 1_000_000;

/** Price per million tokens, by deployment name. */
export type ModelPrices = Readonly<Record<string, { readonly input: number; readonly output: number }>>;

export interface UsageLog {
  record(feature: string, deployment: string, usage: Usage | null): Promise<void>;
  report(): Promise<UsageResponse>;
}

/** Waits for the recording, because the host may stop the function after the reply, but never fails or stalls it. */
export async function recordSafely(record: () => Promise<void>, log: Log, timeoutMs = RECORD_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Recording took too long')), timeoutMs);
  });
  try {
    await Promise.race([record(), timeout]);
  } catch (error) {
    log('error', 'Usage was not recorded', describeError(error));
  } finally {
    clearTimeout(timer);
  }
}

interface UsageLogOptions {
  readonly counters: Counters;
  readonly prices: ModelPrices;
  readonly now?: () => Date;
}

/** Token totals per day, feature and model. Holds nothing about who made a request. */
export function createUsageLog({ counters, prices, now = () => new Date() }: UsageLogOptions): UsageLog {
  return {
    async record(feature, deployment, usage) {
      await counters.add(
        { partitionKey: toDayKey(now()), rowKey: `${feature}${KEY_SEPARATOR}${deployment}` },
        { requests: 1, inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 },
      );
    },
    async report() {
      const firstDay = toDayKey(new Date(now().getTime() - (USAGE_DAYS - 1) * DAY_MS));
      const stored = await counters.listSince(firstDay);
      const keys = [...new Set(stored.map((row) => row.rowKey))].sort();
      return {
        days: USAGE_DAYS,
        rows: keys.map((key) => {
          const [feature = '', deployment = ''] = key.split(KEY_SEPARATOR);
          const total = (name: string) =>
            stored.filter((row) => row.rowKey === key).reduce((sum, row) => sum + (row.counts[name] ?? 0), 0);
          const inputTokens = total('inputTokens');
          const outputTokens = total('outputTokens');
          const price = Object.hasOwn(prices, deployment) ? prices[deployment] : undefined;
          return {
            feature,
            deployment,
            requests: total('requests'),
            inputTokens,
            outputTokens,
            estimatedCost: price ? (inputTokens * price.input + outputTokens * price.output) / TOKENS_PER_PRICE_UNIT : null,
          };
        }),
      };
    },
  };
}
