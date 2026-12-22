import { expect, test, vi } from 'vitest';
import { createStatusHandler, createUsageHandler } from '../src/admin';
import type { AskModel } from '../src/foundry';

const request = (headers: Record<string, string> = { authorization: 'Bearer t' }) => new Request('http://x/', { headers });
const member = async () => ({ ok: true, userId: 'u', name: 'Ann', descriptor: 'd;u' }) as const;
const stranger = async () => ({ ok: false, reason: 'unauthorized' }) as const;
const working: AskModel = async () => ({ text: 'OK', usage: null, truncated: false });
const broken: AskModel = async () => { throw new Error('SECRET provider text'); };

const statusHandler = (overrides: Partial<Parameters<typeof createStatusHandler>[0]> = {}) =>
  createStatusHandler({
    verifyCaller: member, useDailyLimit: async () => true, organization: 'our-org',
    policy: { getDefaults: async () => ({ deploymentFor: () => 'my-model', dailyLimit: 5 }) }, modelFor: () => working, recordUsage: async () => undefined, log: vi.fn(), ...overrides,
  });

test('reports a working model', async () => {
  const reply = await statusHandler()(request());
  expect(reply.jsonBody).toEqual({ organization: 'our-org', models: [{ deployment: 'my-model', features: expect.arrayContaining(['summary']), ok: true }] });
});

test('counts the tokens of a connection test', async () => {
  const recordUsage = vi.fn(async () => undefined);
  await statusHandler({ recordUsage })(request());
  expect(recordUsage).toHaveBeenCalledExactlyOnceWith('connection test', 'my-model', null);
});

test('counts a failed connection test', async () => {
  const recordUsage = vi.fn(async () => undefined);
  await statusHandler({ recordUsage, modelFor: () => broken })(request());
  expect(recordUsage).toHaveBeenCalledExactlyOnceWith('connection test', 'my-model', null);
});

test('reports a broken model without provider details', async () => {
  const reply = await statusHandler({ modelFor: () => broken })(request());
  expect(reply.status).toBe(200);
  expect(reply.jsonBody.models[0].ok).toBe(false);
  expect(JSON.stringify(reply.jsonBody)).not.toContain('SECRET');
});

test.each([
  ['strangers', { verifyCaller: stranger }, 401],
  ['people over their limit', { useDailyLimit: async () => false }, 429],
  ['requests while the settings cannot be read', { policy: { getDefaults: async () => { throw new Error('down'); } } }, 503],
  ['requests while the limit cannot be checked', { useDailyLimit: async () => { throw new Error('down'); } }, 503],
])('does not call a model for %s', async (_name, overrides, status) => {
  const modelFor = vi.fn(() => working);
  expect((await statusHandler({ ...overrides, modelFor })(request())).status).toBe(status);
  expect(modelFor).not.toHaveBeenCalled();
});

const outcomes = [{ feature: 'improve', shown: 3, accepted: 1, edited: 1 }];

test('returns usage to members only', async () => {
  const report = { days: 30, rows: [] };
  const usageLog = { record: vi.fn(), report: vi.fn(async () => report) };
  expect((await createUsageHandler({ verifyCaller: member, usageLog, getOutcomes: async () => outcomes, log: vi.fn() })(request())).jsonBody).toEqual({ ...report, outcomes });
  expect((await createUsageHandler({ verifyCaller: stranger, usageLog, getOutcomes: async () => outcomes, log: vi.fn() })(request())).status).toBe(401);
  expect(usageLog.report).toHaveBeenCalledTimes(1);
});

test('says when usage cannot be read', async () => {
  const usageLog = { record: vi.fn(), report: async () => { throw new Error('down'); } };
  expect((await createUsageHandler({ verifyCaller: member, usageLog, getOutcomes: async () => outcomes, log: vi.fn() })(request())).status).toBe(503);
});
