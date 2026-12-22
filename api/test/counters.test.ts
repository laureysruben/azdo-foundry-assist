import { RestError } from '@azure/data-tables';
import { describe, expect, test, vi } from 'vitest';
import { createCounters, type CounterTable } from '../src/counters';
import { createDailyLimit } from '../src/dailyLimit';
import { createUsageLog } from '../src/usage';

const restError = (statusCode: number) => new RestError('storage error', { statusCode });

/** Behaves like Azure Table storage: every write changes the etag, and stale writes are refused. */
function fakeTable(overrides: Partial<Record<keyof CounterTable, (...args: any[]) => Promise<any>>> = {}) {
  const rows = new Map<string, { count: number; etag: string }>();
  const key = (partition: string, row: string) => `${partition}/${row}`;
  const table = {
    createTable: vi.fn<() => Promise<void>>(async () => undefined),
    getEntity: vi.fn(async (partition: string, row: string) => {
      const found = rows.get(key(partition, row));
      if (!found) throw restError(404);
      return { ...found };
    }),
    createEntity: vi.fn(async (e: any) => {
      if (rows.has(key(e.partitionKey, e.rowKey))) throw restError(409);
      rows.set(key(e.partitionKey, e.rowKey), { ...e, etag: '1' });
    }),
    updateEntity: vi.fn(async (e: any, _mode: string, options: { etag: string }) => {
      const found = rows.get(key(e.partitionKey, e.rowKey))!;
      if (found.etag !== options.etag) throw restError(412);
      rows.set(key(e.partitionKey, e.rowKey), { ...e, etag: `${Number(found.etag) + 1}` });
    }),
    listEntities: vi.fn(async function* (options: any) {
      const from = /ge '(.+)'/.exec(options.queryOptions.filter)![1]!;
      for (const row of rows.values()) if ((row as any).partitionKey >= from) yield row;
    }),
    ...overrides,
  };
  return { table: table as unknown as CounterTable, rows, calls: { createTable: table.createTable as ReturnType<typeof vi.fn<() => Promise<void>>> } };
}
const noon = () => new Date('2026-12-22T12:00:00Z');

describe('daily limit', () => {
  test('allows requests up to the limit and refuses the next one', async () => {
    const { table, rows } = fakeTable();
    const useOne = createDailyLimit({ counters: createCounters(table), now: noon });
    expect([await useOne('a', 2), await useOne('a', 2), await useOne('a', 2)]).toEqual([true, true, false]);
    expect(rows.get('2026-12-22/a')?.count).toBe(2);
  });

  test('counts each person separately', async () => {
    const useOne = createDailyLimit({ counters: createCounters(fakeTable().table), now: noon });
    expect([await useOne('a', 1), await useOne('b', 1)]).toEqual([true, true]);
  });

  test('starts again on the next UTC day', async () => {
    let time = new Date('2026-12-22T23:59:59Z');
    const useOne = createDailyLimit({ counters: createCounters(fakeTable().table), now: () => time });
    expect(await useOne('a', 1)).toBe(true);
    expect(await useOne('a', 1)).toBe(false);
    time = new Date('2026-12-23T00:00:00Z');
    expect(await useOne('a', 1)).toBe(true);
  });

  test('never exceeds the limit with simultaneous requests', async () => {
    const useOne = createDailyLimit({ counters: createCounters(fakeTable().table), now: noon });
    const results = await Promise.all(Array.from({ length: 10 }, () => useOne('a', 3)));
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  test('creates the table once, and tries again if that failed', async () => {
    const { table, calls } = fakeTable();
    calls.createTable.mockRejectedValueOnce(restError(403));
    const useOne = createDailyLimit({ counters: createCounters(table), now: noon });
    await expect(useOne('a', 5)).rejects.toThrow();
    await useOne('a', 5);
    await useOne('a', 5);
    expect(calls.createTable).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['reading fails', { getEntity: async () => { throw restError(500); } }],
    ['writing fails', { createEntity: async () => { throw restError(403); } }],
    ['the count keeps changing', { createEntity: async () => { throw restError(409); } }],
  ])('throws instead of allowing the request when %s', async (_name, overrides) => {
    await expect(createDailyLimit({ counters: createCounters(fakeTable(overrides).table), now: noon })('a', 5)).rejects.toThrow();
  });
});

describe('usage log', () => {
  const setup = () => {
    let time = new Date('2026-12-22T12:00:00Z');
    const tables = Array.from({ length: 3 }, () => createCounters(fakeTable().table));
    const log = createUsageLog({ counters: tables[0]!, months: tables[1]!, places: tables[2]!, prices: { cheap: { input: 1, output: 4 } }, now: () => time });
    return { log, setTime: (t: string) => { time = new Date(t); } };
  };

  test('adds up tokens per feature and model over several days', async () => {
    const { log, setTime } = setup();
    await log.record('summary', 'cheap', { inputTokens: 1_000_000, outputTokens: 0 });
    setTime('2026-12-23T12:00:00Z');
    await log.record('summary', 'cheap', { inputTokens: 0, outputTokens: 500_000 });
    await log.record('summary', 'unpriced', null);
    expect((await log.report()).rows).toEqual([
      { feature: 'summary', deployment: 'cheap', requests: 2, inputTokens: 1_000_000, outputTokens: 500_000, estimatedCost: 3 },
      { feature: 'summary', deployment: 'unpriced', requests: 1, inputTokens: 0, outputTokens: 0, estimatedCost: null },
    ]);
  });

  test('counts tokens per calendar month', async () => {
    const { log, setTime } = setup();
    expect(await log.getMonthTokens()).toBe(0);
    await log.record('summary', 'cheap', { inputTokens: 10, outputTokens: 5 });
    await log.record('review', 'cheap', { inputTokens: 100, outputTokens: 0 });
    expect(await log.getMonthTokens()).toBe(115);
    setTime('2027-01-01T00:00:00Z');
    expect(await log.getMonthTokens()).toBe(0);
  });

  test('reserves tokens, so that requests at the same time cannot pass the limit together', async () => {
    const { log } = setup();
    const allowed = await Promise.all(Array.from({ length: 20 }, () => log.reserve(400, 1_000)));
    expect(allowed.filter(Boolean)).toHaveLength(3);
    await log.record('summary', 'cheap', { inputTokens: 90, outputTokens: 10 }, undefined, 400);
    expect(await log.getMonthTokens()).toBe(900);
    await log.record('summary', 'cheap', null, undefined, 400); // cut off, so it can still cost something
    expect(await log.getMonthTokens()).toBe(900);
  });

  test('adds up per project and repository, the largest first', async () => {
    const { log } = setup();
    const tokens = (inputTokens: number) => ({ inputTokens, outputTokens: 0 });
    await log.record('summary', 'cheap', tokens(1_000_000), { projectId: 'p' });
    await log.record('review', 'cheap', tokens(2_000_000), { projectId: 'p', repositoryId: 'r' });
    await log.record('review', 'cheap', tokens(1_000_000), { projectId: 'p', repositoryId: 'r' });
    await log.record('gaps', 'unpriced', tokens(1), { projectId: 'p' });
    await log.record('connection test', 'cheap', null);
    expect(await log.reportPlaces()).toEqual([
      { projectId: 'p', repositoryId: 'r', requests: 2, inputTokens: 3_000_000, outputTokens: 0, estimatedCost: 3 },
      { projectId: 'p', repositoryId: null, requests: 2, inputTokens: 1_000_001, outputTokens: 0, estimatedCost: null },
    ]);
  });

  test('covers exactly 30 days', async () => {
    const { log, setTime } = setup();
    await log.record('summary', 'cheap', null);
    setTime('2027-01-20T12:00:00Z');
    expect((await log.report()).rows).toHaveLength(1);
    setTime('2027-01-21T12:00:00Z');
    expect((await log.report()).rows).toHaveLength(0);
  });
});

test('loses nothing when many additions arrive together', async () => {
  const { table, rows } = fakeTable();
  const [a, b] = [createCounters(table), createCounters(table)]; // two instances sharing one table
  await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).add({ partitionKey: 'd', rowKey: 'r' }, { count: 1 })));
  expect([...rows.values()]).toEqual([expect.objectContaining({ count: 40 })]);
});
