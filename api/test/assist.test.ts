import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import OpenAI from 'openai';
import { projectSettingsSchema, WORK_ITEM_FEATURES } from '@assist/shared';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createAssistHandler } from '../src/assist';
import { createModel } from '../src/foundry';
import { buildPrompt } from '../src/prompt';
import { recordSafely } from '../src/usage';

// Runs the handler with the real OpenAI SDK against a local stand-in for Foundry.
const servers: Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close(); }); });

type Reply = { status?: number; json: unknown };
type Options = Partial<Pick<Parameters<typeof createAssistHandler>[0], 'verifyCaller' | 'authorize' | 'useDailyLimit' | 'recordUsage' | 'releaseTokens' | 'readAs' | 'reserveTokens'>>;
async function setup(replies: Record<string, Reply>, options: Options = {}) {
  const calls: { path: string; body: any }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const path = req.url!.replace('/openai/v1', '');
      calls.push({ path, body: JSON.parse(Buffer.concat(chunks).toString()) });
      const reply = replies[path] ?? { status: 404, json: {} };
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply.json));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new OpenAI({ baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1/`, apiKey: 'test', maxRetries: 0 });
  const log = vi.fn();
  const recordUsage = vi.fn(options.recordUsage ?? (async () => undefined));
  const readAs = options.readAs ?? (() => async () => { throw new Error('no context'); });
  const handler = createAssistHandler({
    readAs, reserveTokens: async () => true, releaseTokens: async () => undefined, organization: 'our-org', getProjectSettings: async () => projectSettingsSchema.parse({ lookups: [] }),
    verifyCaller: async () => ({ ok: true, userId: 'user-1', name: 'Ann', descriptor: 'd;u' }), authorize: async () => ({ ok: true, deployment: 'my-model', dailyLimit: 7, monthlyTokens: 1_000 }), useDailyLimit: async () => true,
    ...options, recordUsage, log, modelFor: (deployment) => createModel({ client, deployment }),
  });
  const send = async (body: unknown, headers: Record<string, string> = { authorization: 'Bearer user-token' }) =>
    handler(new Request('http://x/', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  return { calls, log, recordUsage, send };
}

const answer = { summary: 'Users cannot log in.', decisions: [], openQuestions: ['Since when?'], actionItems: [], usedSources: [] };
const { usedSources: _unused, ...shownAnswer } = answer;
const responses = (text: string, status = 'completed'): Reply => ({ json: {
  id: 'r', object: 'response', status, usage: { input_tokens: 50, output_tokens: 7 },
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
} });
const workItem = { type: 'Bug', title: 'Login fails', description: 'SECRET-DETAIL users see an error' };
const projectId = '11111111-1111-4111-8111-111111111111';
const summary = { feature: 'summary', projectId, workItem };

describe('POST /api/assist', () => {
  test('returns the checked result and token usage', async () => {
    const { send, calls, recordUsage } = await setup({ '/responses': responses(JSON.stringify(answer)) });
    const reply = await send(summary);
    expect(reply.status).toBe(200);
    expect(reply.jsonBody).toEqual({ result: shownAnswer, sources: [], problems: [], usage: { inputTokens: 50, outputTokens: 7 } });
    expect(recordUsage).toHaveBeenCalledWith('summary', 'my-model', { inputTokens: 50, outputTokens: 7 }, { projectId }, expect.any(Number));
    expect(calls[0]!.body).toMatchObject({ model: 'my-model', store: false, text: { format: { type: 'json_schema', name: 'summary', strict: true } } });
    expect(calls[0]!.body.instructions).not.toContain('SECRET-DETAIL');
    expect(calls[0]!.body.input).toContain('SECRET-DETAIL');
  });

  test('uses the model and the limit from the settings', async () => {
    const useDailyLimit = vi.fn(async () => true);
    const authorize = vi.fn(async () => ({ ok: true, deployment: 'other-model', dailyLimit: 3, monthlyTokens: 1_000 }) as const);
    const { send, calls } = await setup({ '/responses': responses(JSON.stringify(answer)) }, { authorize, useDailyLimit });
    await send(summary);
    expect(authorize).toHaveBeenCalledWith({ userId: 'user-1', name: 'Ann', descriptor: 'd;u', token: 'user-token' }, 'summary', projectId, undefined);
    expect(useDailyLimit).toHaveBeenCalledWith('user-1', 3, undefined);
    expect(calls[0]!.body.model).toBe('other-model');
  });

  test.each([
    ['403 without access', async () => ({ ok: false, reason: 'no access' }) as const, 403],
    ['503 when access cannot be checked', async () => { throw new Error('down'); }, 503],
  ])('answers %s, before it counts the request or calls the model', async (_name, authorize, status) => {
    const useDailyLimit = vi.fn(async () => true);
    const { send, calls, log } = await setup({}, { authorize, useDailyLimit });
    expect((await send(summary)).status).toBe(status);
    expect(useDailyLimit).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/user-token|SECRET-DETAIL|Ann/);
  });

  test.each([
    ['429 at the monthly limit', async () => false, 429],
    ['503 when the month cannot be read', async () => { throw new Error('down'); }, 503],
  ])('answers %s, without calling the model', async (_name, reserveTokens, status) => {
    const { send, calls } = await setup({}, { reserveTokens });
    expect((await send(summary)).status).toBe(status);
    expect(calls).toEqual([]);
  });

  test('uses Chat Completions for models without Responses support', async () => {
    const { send, calls } = await setup({
      '/responses': { status: 400, json: { error: { message: 'Model not supported' } } },
      '/chat/completions': { json: { choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 6 } } },
    });
    expect((await send(summary)).jsonBody).toEqual({ result: shownAnswer, sources: [], problems: [], usage: { inputTokens: 5, outputTokens: 6 } });
    expect(calls[1]!.body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'summary', strict: true } });
  });

  test.each([
    ['a cut-off answer', responses(JSON.stringify(answer), 'incomplete')],
    ['an answer that is not JSON', responses('Sorry')],
    ['an answer in the wrong shape', responses('{"summary":1}')],
  ])('refuses %s, and still counts its tokens', async (_name, reply) => {
    const { send, recordUsage } = await setup({ '/responses': reply });
    expect((await send(summary)).status).toBe(502);
    expect(recordUsage).toHaveBeenCalledTimes(1);
  });

  test('keeps private text out of logs and error replies', async () => {
    const { send, log } = await setup({ '/responses': { status: 400, json: { error: { message: 'bad input: SECRET-DETAIL', code: 'content_filter' } } } });
    const reply = await send(summary);
    expect(reply.status).toBe(502);
    expect(JSON.stringify([reply, log.mock.calls])).not.toContain('SECRET-DETAIL');
    expect(log).toHaveBeenCalledWith('error', 'Model request failed', expect.objectContaining({ status: 400, feature: 'summary', userId: 'user-1' }));
  });

  test('gives reserved tokens back when the person reached the daily limit', async () => {
    const releaseTokens = vi.fn(async () => undefined);
    const { send, recordUsage } = await setup({}, { useDailyLimit: async () => false, releaseTokens });
    expect((await send(summary)).status).toBe(429);
    expect(releaseTokens).toHaveBeenCalledWith(expect.any(Number));
    expect(recordUsage).not.toHaveBeenCalled();
  });

  test.each([[400, true], [500, false]])('after the answer %i of the model, gives reserved tokens back: %s', async (status, isGivenBack) => {
    const { send, recordUsage } = await setup({ '/responses': { status, json: {} } });
    await send(summary);
    const [, , , , released] = recordUsage.mock.calls[0] as unknown as [string, string, null, object, number];
    expect(released > 0).toBe(isGivenBack);
  });

  test('finishes recording before it replies, and counts failed requests', async () => {
    let finish = () => {};
    const recording = new Promise<void>((resolve) => { finish = resolve; });
    const { send, recordUsage } = await setup({ '/responses': { status: 500, json: {} } }, { recordUsage: () => recording });
    let replied = false;
    const reply = send(summary).then((r) => { replied = true; return r; });
    await vi.waitFor(() => expect(recordUsage).toHaveBeenCalledWith('summary', 'my-model', null, { projectId }, expect.any(Number)));
    await new Promise((r) => setTimeout(r, 20));
    expect(replied).toBe(false);
    finish();
    expect((await reply).status).toBe(502);
  });

  test('does not wait forever for storage', async () => {
    const log = vi.fn();
    await recordSafely(() => new Promise(() => {}), log, 10);
    expect(log).toHaveBeenCalledWith('error', 'Usage was not recorded', expect.anything());
  });

  test('still answers when usage cannot be recorded', async () => {
    const { send, log } = await setup({ '/responses': responses(JSON.stringify(answer)) }, { recordUsage: async () => { throw new Error('down'); } });
    expect((await send(summary)).status).toBe(200);
    expect(log).toHaveBeenCalledWith('error', 'Usage was not recorded', expect.anything());
  });

  test.each([
    ['no token', {}, summary, {}, 401],
    ['a stranger', { verifyCaller: async () => ({ ok: false, reason: 'unauthorized' }) as const }, summary, undefined, 401],
    ['an unreachable Azure DevOps', { verifyCaller: async () => ({ ok: false, reason: 'unavailable' }) as const }, summary, undefined, 503],
    ['text that is not JSON', {}, 'nonsense', undefined, 400],
    ['an unknown feature', {}, { ...summary, feature: 'constructor' }, undefined, 400],
    ['no title', {}, { feature: 'summary', workItem: { ...workItem, title: ' ' } }, undefined, 400],
    ['fields that are too long together', {}, { feature: 'summary', workItem: { ...workItem, description: 'x'.repeat(15_000), reproSteps: 'x'.repeat(15_000) } }, undefined, 400],
    ['a huge body', {}, 'x'.repeat(150_001), undefined, 413],
    ['a person over the limit', { useDailyLimit: async () => false }, summary, undefined, 429],
    ['a limit that cannot be checked', { useDailyLimit: async () => { throw new Error('down'); } }, summary, undefined, 503],
  ] as [string, Options, unknown, Record<string, string> | undefined, number][])('does not call the model for %s', async (_name, options, body, headers, status) => {
    const { send, calls } = await setup({ '/responses': responses(JSON.stringify(answer)) }, options);
    expect((await send(body, headers)).status).toBe(status);
    expect(calls).toHaveLength(0);
  });

  test.each(WORK_ITEM_FEATURES)('%s has a schema that strict model output accepts', (feature) => {
    const { schema } = buildPrompt(feature, { type: '', title: 't', description: '', reproSteps: '', acceptanceCriteria: '' }).format!;
    const check = (node: any): void => {
      if (node.type === 'object') {
        expect(node.additionalProperties).toBe(false);
        expect([...node.required].sort()).toEqual(Object.keys(node.properties).sort());
        Object.values(node.properties).forEach(check);
      }
      if (node.type === 'array') check(node.items);
      expect(Object.keys(node).filter((k) => /^(min|max|pattern|default|\$)/.test(k))).toEqual([]);
    };
    check(schema);
  });
});
