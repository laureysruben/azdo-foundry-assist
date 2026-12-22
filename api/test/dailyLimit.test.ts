import { RestError } from '@azure/data-tables';
import { describe, expect, test, vi } from 'vitest';
import { createDailyLimit, type UsageTable } from '../src/dailyLimit';

const restError = (statusCode: number) => new RestError('storage error', { statusCode });

/** Behaves like Azure Table storage: every write changes the etag, and stale writes are refused. */
function fakeTable(overrides: Partial<Record<keyof UsageTable, (...args: any[]) => Promise<any>>> = {}) {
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
      rows.set(key(e.partitionKey, e.rowKey), { count: e.count, etag: '1' });
    }),
    updateEntity: vi.fn(async (e: any, _mode: string, options: { etag: string }) => {
      const found = rows.get(key(e.partitionKey, e.rowKey))!;
      if (found.etag !== options.etag) throw restError(412);
      rows.set(key(e.partitionKey, e.rowKey), { count: e.count, etag: `${Number(found.etag) + 1}` });
    }),
    ...overrides,
  };
  return { table: table as unknown as UsageTable, rows, calls: { createTable: table.createTable as ReturnType<typeof vi.fn<() => Promise<void>>> } };
}
const noon = () => new Date('2026-12-22T12:00:00Z');

describe('daily limit', () => {
  test('allows requests up to the limit and refuses the next one', async () => {
    const { table, rows } = fakeTable();
    const useOne = createDailyLimit({ table, limit: 2, now: noon });
    expect([await useOne('a'), await useOne('a'), await useOne('a')]).toEqual([true, true, false]);
    expect(rows.get('2026-12-22/a')?.count).toBe(2);
  });

  test('counts each person separately', async () => {
    const useOne = createDailyLimit({ table: fakeTable().table, limit: 1, now: noon });
    expect([await useOne('a'), await useOne('b')]).toEqual([true, true]);
  });

  test('starts again on the next UTC day', async () => {
    let time = new Date('2026-12-22T23:59:59Z');
    const useOne = createDailyLimit({ table: fakeTable().table, limit: 1, now: () => time });
    expect(await useOne('a')).toBe(true);
    expect(await useOne('a')).toBe(false);
    time = new Date('2026-12-23T00:00:00Z');
    expect(await useOne('a')).toBe(true);
  });

  test('never exceeds the limit with simultaneous requests', async () => {
    const useOne = createDailyLimit({ table: fakeTable().table, limit: 3, now: noon });
    const results = await Promise.all(Array.from({ length: 10 }, () => useOne('a')));
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  test('creates the table once, and tries again if that failed', async () => {
    const { table, calls } = fakeTable();
    calls.createTable.mockRejectedValueOnce(restError(403));
    const useOne = createDailyLimit({ table, limit: 5, now: noon });
    await expect(useOne('a')).rejects.toThrow();
    await useOne('a');
    await useOne('a');
    expect(calls.createTable).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['reading fails', { getEntity: async () => { throw restError(500); } }],
    ['writing fails', { createEntity: async () => { throw restError(403); } }],
    ['the count keeps changing', { createEntity: async () => { throw restError(409); } }],
  ])('throws instead of allowing the request when %s', async (_name, overrides) => {
    await expect(createDailyLimit({ table: fakeTable(overrides).table, limit: 5, now: noon })('a')).rejects.toThrow();
  });
});
