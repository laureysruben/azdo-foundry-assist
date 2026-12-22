import { expect, test, vi } from 'vitest';
import { createStatusHandler, createUsageHandler } from '../src/admin';
import type { StreamText } from '../src/foundry';

const request = (headers: Record<string, string> = { authorization: 'Bearer t' }) => new Request('http://x/', { headers });
const member = async () => ({ ok: true, userId: 'u' }) as const;
const stranger = async () => ({ ok: false, reason: 'unauthorized' }) as const;
const working: StreamText = async function* () { yield { type: 'done', usage: null, truncated: false }; };
const broken: StreamText = async function* () { throw new Error('SECRET provider text'); };

const statusHandler = (overrides: Partial<Parameters<typeof createStatusHandler>[0]> = {}) =>
  createStatusHandler({
    verifyCaller: member, useDailyLimit: async () => true, organization: 'our-org',
    deploymentFor: () => 'my-model', streamTextFor: () => working, log: vi.fn(), ...overrides,
  });

test('reports a working model', async () => {
  const reply = await statusHandler()(request());
  expect(reply.jsonBody).toEqual({ organization: 'our-org', models: [{ deployment: 'my-model', features: expect.arrayContaining(['summary']), ok: true }] });
});

test('reports a broken model without provider details', async () => {
  const reply = await statusHandler({ streamTextFor: () => broken })(request());
  expect(reply.status).toBe(200);
  expect(reply.jsonBody.models[0].ok).toBe(false);
  expect(JSON.stringify(reply.jsonBody)).not.toContain('SECRET');
});

test.each([
  ['strangers', { verifyCaller: stranger }, 401],
  ['people over their limit', { useDailyLimit: async () => false }, 429],
  ['requests while the limit cannot be checked', { useDailyLimit: async () => { throw new Error('down'); } }, 503],
])('does not call a model for %s', async (_name, overrides, status) => {
  const streamTextFor = vi.fn(() => working);
  expect((await statusHandler({ ...overrides, streamTextFor })(request())).status).toBe(status);
  expect(streamTextFor).not.toHaveBeenCalled();
});

test('returns usage to members only', async () => {
  const report = { days: 30, rows: [] };
  const usageLog = { record: vi.fn(), report: vi.fn(async () => report) };
  expect((await createUsageHandler({ verifyCaller: member, usageLog, log: vi.fn() })(request())).jsonBody).toEqual(report);
  expect((await createUsageHandler({ verifyCaller: stranger, usageLog, log: vi.fn() })(request())).status).toBe(401);
  expect(usageLog.report).toHaveBeenCalledTimes(1);
});

test('says when usage cannot be read', async () => {
  const usageLog = { record: vi.fn(), report: async () => { throw new Error('down'); } };
  expect((await createUsageHandler({ verifyCaller: member, usageLog, log: vi.fn() })(request())).status).toBe(503);
});
