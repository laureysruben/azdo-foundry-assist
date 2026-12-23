import { USAGE_DAYS, type Usage, type UsageResponse } from '@assist/shared';
import { daysAgo, toDayKey, type CounterRow, type Counters } from './counters';
import { describeError, type Log } from './http';

const KEY_SEPARATOR = '|';
const MONTH_LENGTH = 'YYYY-MM'.length;
const RECORD_TIMEOUT_MS = 3_000;
const TOKENS_PER_PRICE_UNIT = 1_000_000;

/** Price per million tokens, by deployment name. */
export type ModelPrices = Readonly<Record<string, { readonly input: number; readonly output: number }>>;

export interface Place {
  readonly projectId: string;
  readonly repositoryId?: string;
}
export interface UsageLog {
  /** Takes tokens from this month before a request starts, so that requests at the same time cannot pass the limit together. False when the limit is reached. */
  reserve(tokens: number, limit: number): Promise<boolean>;
  release(tokens: number): Promise<void>;
  /** Counts the real tokens, and gives back the reserved ones. */
  record(feature: string, deployment: string, usage: Usage | null, place?: Place, reserved?: number): Promise<void>;
  /** All tokens since the start of the month. */
  getMonthTokens(): Promise<number>;
  report(): Promise<Pick<UsageResponse, 'days' | 'rows'>>;
  reportPlaces(): Promise<UsageResponse['places']>;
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
  readonly months: Counters;
  readonly places: Counters;
  readonly prices: ModelPrices;
  readonly now?: () => Date;
}

/** Token totals per day, by feature and model and by project. Holds nothing about who made a request. */
export function createUsageLog({ counters, months, places, prices, now = () => new Date() }: UsageLogOptions): UsageLog {
  const monthKey = () => ({ partitionKey: 'month', rowKey: toDayKey(now()).slice(0, MONTH_LENGTH) });
  const listRecent = async (table: Counters) => sumByRow(await table.listSince(daysAgo(now(), USAGE_DAYS - 1)));
  const costOf = (deployment: string, { inputTokens, outputTokens }: Totals): number | null => {
    const price = Object.hasOwn(prices, deployment) ? prices[deployment] : undefined;
    return price ? (inputTokens * price.input + outputTokens * price.output) / TOKENS_PER_PRICE_UNIT : null;
  };

  return {
    reserve: (tokens, limit) => months.add(monthKey(), { tokens }, ({ tokens: used = 0 }) => used < limit),
    release: async (tokens) => { await months.add(monthKey(), { tokens: -tokens }); },
    async record(feature, deployment, usage, place, reserved = 0) {
      const { inputTokens, outputTokens } = usage ?? { inputTokens: 0, outputTokens: 0 };
      const amounts = { requests: 1, inputTokens, outputTokens };
      const partitionKey = toDayKey(now());
      await Promise.all([
        months.add(monthKey(), { tokens: inputTokens + outputTokens - reserved }),
        counters.add({ partitionKey, rowKey: [feature, deployment].join(KEY_SEPARATOR) }, amounts),
        ...(place ? [places.add({ partitionKey, rowKey: [place.projectId, place.repositoryId ?? '', deployment].join(KEY_SEPARATOR) }, amounts)] : []),
      ]);
    },
    getMonthTokens: async () => Math.max(0, (await months.get(monthKey())).tokens ?? 0),
    async report() {
      const rows = (await listRecent(counters)).map(([key, totals]) => {
        const [feature = '', deployment = ''] = key.split(KEY_SEPARATOR);
        return { feature, deployment, ...totals, estimatedCost: costOf(deployment, totals) };
      });
      return { days: USAGE_DAYS, rows };
    },
    async reportPlaces() {
      const parts = (await listRecent(places)).map(([key, totals]) => {
        const [projectId = '', repositoryId = '', deployment = ''] = key.split(KEY_SEPARATOR);
        return { projectId, repositoryId: repositoryId || null, ...totals, estimatedCost: costOf(deployment, totals) };
      });
      // One row per place, also when it used several models.
      const byPlace = Map.groupBy(parts, ({ projectId, repositoryId }) => [projectId, repositoryId].join(KEY_SEPARATOR));
      return [...byPlace.values()]
        .map((group) => group.reduce((sum, part) => ({
          ...sum,
          ...addTotals(sum, part),
          estimatedCost: sum.estimatedCost === null || part.estimatedCost === null ? null : sum.estimatedCost + part.estimatedCost,
        })))
        .sort((a, b) => b.inputTokens + b.outputTokens - a.inputTokens - a.outputTokens);
    },
  };
}

interface Totals {
  readonly requests: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}
const NOTHING: Totals = { requests: 0, inputTokens: 0, outputTokens: 0 };
const addTotals = (a: Totals, b: Partial<Totals>): Totals => ({
  requests: a.requests + (b.requests ?? 0),
  inputTokens: a.inputTokens + (b.inputTokens ?? 0),
  outputTokens: a.outputTokens + (b.outputTokens ?? 0),
});

function sumByRow(rows: readonly CounterRow[]): [string, Totals][] {
  const byKey = Map.groupBy(rows, ({ rowKey }) => rowKey);
  return [...byKey].map(([key, days]): [string, Totals] => [key, days.reduce((sum, { counts }) => addTotals(sum, counts), NOTHING)]).sort(([a], [b]) => (a < b ? -1 : 1));
}
