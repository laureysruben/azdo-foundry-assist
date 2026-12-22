import { MAX_DIFF_LENGTH } from '@assist/shared';
import { expect, test, vi } from 'vitest';
import type { AskModel } from '../src/foundry';
import { createReviewHandler } from '../src/review';

const result = { summary: 's', comments: [{ path: '/a', line: 1, severity: 'high', message: 'm' }] };
const body = { title: 't', description: 'd', instructions: 'OUR-RULES', files: [{ path: '/a', diff: '+1 CODE' }], known: [] };
async function send(request: unknown) {
  const ask = vi.fn<AskModel>(async () => ({ text: JSON.stringify(result), truncated: false, usage: null }));
  const recordUsage = vi.fn(async () => undefined);
  const handler = createReviewHandler({ verifyCaller: async () => ({ ok: true, userId: 'u' }), useDailyLimit: async () => true, modelFor: () => ask, recordUsage, log: vi.fn() });
  const reply = await handler(new Request('http://x/', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(request) }));
  return { reply, ask, recordUsage };
}

test('reviews with the team rules as instructions and the code as input', async () => {
  const { reply, ask, recordUsage } = await send(body);
  expect(reply.jsonBody).toEqual({ result, usage: null });
  const prompt = ask.mock.calls[0]![0];
  expect(prompt.instructions).toContain('OUR-RULES');
  expect(prompt.instructions).not.toContain('CODE');
  expect(prompt.input).toContain('CODE');
  expect(JSON.stringify(prompt.format)).not.toMatch(/"(minimum|maximum)"/);
  expect(recordUsage).toHaveBeenCalledWith('review', null);
});

test('refuses diffs that are too long together', async () => {
  const half = '+'.repeat(MAX_DIFF_LENGTH / 2 + 1);
  const { reply, ask } = await send({ ...body, files: [{ path: '/a', diff: half }, { path: '/b', diff: half }] });
  expect(reply.status).toBe(400);
  expect(ask).not.toHaveBeenCalled();
});
