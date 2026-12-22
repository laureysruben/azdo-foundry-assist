import { expect, test, vi } from 'vitest';
import type { Counters } from '../src/counters';
import { createFeedbackHandler, reportOutcomes } from '../src/feedback';

const now = () => new Date('2026-12-22T12:00:00Z');
const post = (body: string) => new Request('http://x/', { method: 'POST', headers: { authorization: 'Bearer t' }, body });
const setup = (add: Counters['add'] = async () => true, ok = true) => {
  const counters = { add: vi.fn(add), get: vi.fn(), listSince: vi.fn(async () => []) };
  const verifyCaller = async () => (ok ? ({ ok: true, userId: 'user-1', name: 'Ann', descriptor: 'd;u' }) as const : ({ ok: false, reason: 'unauthorized' }) as const);
  return { counters, handler: createFeedbackHandler({ verifyCaller, counters, log: vi.fn(), now }) };
};

test('counts per feature and day, without the user', async () => {
  const { counters, handler } = setup();
  expect((await handler(post('{"feature":"improve","accepted":2,"edited":1}'))).status).toBe(200);
  expect(counters.add).toHaveBeenCalledWith({ partitionKey: '2026-12-22', rowKey: 'improve' }, { shown: 0, accepted: 2, edited: 1 });
});

test.each(['nonsense', '{"feature":"other"}', '{"feature":"improve","shown":-1}', '{"feature":"improve","shown":1e9}', `{"feature":"improve","x":"${'x'.repeat(1_000)}"}`])('refuses %.40s', async (body) => {
  const { counters, handler } = setup();
  expect((await handler(post(body))).status).toBe(400);
  expect(counters.add).not.toHaveBeenCalled();
});

test('refuses strangers, and reports storage trouble', async () => {
  expect((await setup(undefined, false).handler(post('{"feature":"improve"}'))).status).toBe(401);
  expect((await setup(async () => { throw new Error('down'); }).handler(post('{"feature":"improve"}'))).status).toBe(503);
});

test('adds up the last 30 days', async () => {
  const row = (partitionKey: string, rowKey: string, counts: Record<string, number>) => ({ partitionKey, rowKey, counts });
  const listSince = vi.fn(async () => [row('a', 'tests', { shown: 2 }), row('a', 'improve', { shown: 3, accepted: 1 }), row('b', 'improve', { shown: 1, edited: 1 })]);
  expect(await reportOutcomes({ add: vi.fn(), get: vi.fn(), listSince }, now())).toEqual([
    { feature: 'improve', shown: 4, accepted: 1, edited: 1 }, { feature: 'tests', shown: 2, accepted: 0, edited: 0 },
  ]);
  expect(listSince).toHaveBeenCalledWith('2026-11-23');
});
