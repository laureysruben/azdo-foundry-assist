import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import OpenAI from 'openai';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSummarizeHandler } from '../src/summarize';
import { createTextStreamer } from '../src/foundry';

// Runs the handler with the real OpenAI SDK against a local stand-in for Foundry.
const servers: Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => { s.closeAllConnections(); s.close(); }); });

type Reply = { status?: number; json?: unknown; events?: unknown[] };
async function setup(replies: Record<string, Reply>, caller: Awaited<ReturnType<Parameters<typeof createSummarizeHandler>[0]['verifyCaller']>> = { ok: true, userId: 'user-1' }, useDailyLimit: (userId: string) => Promise<boolean> = async () => true) {
  const calls: { path: string; body: any }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      const path = req.url!.replace('/openai/v1', '');
      calls.push({ path, body: JSON.parse(Buffer.concat(chunks).toString()) });
      const reply = replies[path] ?? { status: 404, json: {} };
      if (reply.events) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        reply.events.forEach((e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply.json));
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new OpenAI({ baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/openai/v1/`, apiKey: 'test', maxRetries: 0 });
  const verifyCaller = vi.fn(async (_token: string) => caller);
  const log = vi.fn();
  const recordUsage = vi.fn(async (_usage: unknown) => undefined as void);
  const handler = createSummarizeHandler({ verifyCaller, useDailyLimit, streamText: createTextStreamer({ client, deployment: 'my-model' }), recordUsage, log });
  const send = async (body: unknown, headers: Record<string, string> = { authorization: 'Bearer user-token' }) => {
    const init = await handler(new Request('http://localhost/api/summarize', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }));
    const text = await new Response(init.body as BodyInit).text();
    return { status: init.status, text, events: () => text.trim().split('\n').map((l) => JSON.parse(l)) };
  };
  return { calls, verifyCaller, log, recordUsage, send };
}

const workItem = { title: 'Login fails', description: 'SECRET-DETAIL users see an error' };
const responsesOk: Reply = { events: [
  { type: 'response.output_text.delta', delta: 'Users ' },
  { type: 'response.output_text.delta', delta: 'cannot log in.' },
  { type: 'response.completed', response: { usage: { input_tokens: 50, output_tokens: 7 } } },
] };

describe('POST /api/summarize', () => {
  test('streams the summary and token usage', async () => {
    const { send, calls, verifyCaller } = await setup({ '/responses': responsesOk });
    const result = await send(workItem);
    expect(result.status).toBe(200);
    expect(result.events()).toEqual([
      { type: 'delta', text: 'Users ' },
      { type: 'delta', text: 'cannot log in.' },
      { type: 'done', usage: { inputTokens: 50, outputTokens: 7 }, truncated: false },
    ]);
    expect(verifyCaller).toHaveBeenCalledWith('user-token');
    expect(calls[0]!.body).toMatchObject({ model: 'my-model', stream: true, store: false });
  });

  test('records token usage, and still answers when that fails', async () => {
    const { send, recordUsage, log } = await setup({ '/responses': responsesOk });
    recordUsage.mockRejectedValueOnce(new Error('storage down'));
    expect((await send(workItem)).events().at(-1)).toMatchObject({ type: 'done' });
    expect(recordUsage).toHaveBeenCalledWith({ inputTokens: 50, outputTokens: 7 });
    expect(log).toHaveBeenCalledWith('error', 'Usage was not recorded', expect.anything());
  });

  test('keeps work item text out of the instructions', async () => {
    const { send, calls } = await setup({ '/responses': responsesOk });
    await send(workItem);
    expect(calls[0]!.body.instructions).not.toContain('SECRET-DETAIL');
    expect(JSON.stringify(calls[0]!.body.input)).toContain('SECRET-DETAIL');
  });

  test('falls back to chat completions when the model has no Responses support', async () => {
    const { send, calls } = await setup({
      '/responses': { status: 400, json: { error: { message: 'Model not supported' } } },
      '/chat/completions': { events: [
        { choices: [{ delta: { content: 'Short.' }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } },
      ] },
    });
    expect((await send(workItem)).events()).toEqual([
      { type: 'delta', text: 'Short.' },
      { type: 'done', usage: { inputTokens: 9, outputTokens: 2 }, truncated: false },
    ]);
    expect(calls.map((c) => c.path)).toEqual(['/responses', '/chat/completions']);
  });

  test('does not fall back on other bad requests', async () => {
    const { send, calls } = await setup({ '/responses': { status: 400, json: { error: { message: 'Content filtered' } } } });
    expect((await send(workItem)).events()).toEqual([{ type: 'error', message: expect.any(String) }]);
    expect(calls).toHaveLength(1);
  });

  test('marks a summary that hit the length limit', async () => {
    const { send } = await setup({ '/responses': { events: [
      { type: 'response.output_text.delta', delta: 'Part' },
      { type: 'response.incomplete', response: { usage: { input_tokens: 1, output_tokens: 1 } } },
    ] } });
    expect((await send(workItem)).events().at(-1)).toMatchObject({ type: 'done', truncated: true });
  });

  test.each([
    ['a failed response', [{ type: 'response.failed', response: {} }]],
    ['a stream that stops early', [{ type: 'response.output_text.delta', delta: 'Half' }]],
  ])('ends with an error after %s', async (_name, events) => {
    const { send } = await setup({ '/responses': { events } });
    expect((await send(workItem)).events().at(-1)).toMatchObject({ type: 'error' });
  });

  test('hides provider details from the user, and content from the logs', async () => {
    const { send, log } = await setup({ '/responses': { status: 401, json: { error: { message: 'INTERNAL-REASON SECRET-DETAIL' } } } });
    expect((await send(workItem)).text).not.toContain('INTERNAL-REASON');
    expect(log).toHaveBeenCalledWith('error', expect.any(String), expect.objectContaining({ status: 401, userId: 'user-1' }));
    expect(JSON.stringify(log.mock.calls)).not.toContain('SECRET-DETAIL');
  });

  test.each([
    ['missing token', {}, { ok: true, userId: 'x' } as const, 401],
    ['rejected token', { authorization: 'Bearer bad' }, { ok: false, reason: 'unauthorized' } as const, 401],
    ['Azure DevOps outage', { authorization: 'Bearer t' }, { ok: false, reason: 'unavailable' } as const, 503],
  ])('never calls the model on %s', async (_name, headers, caller, status) => {
    const { send, calls } = await setup({ '/responses': responsesOk }, caller);
    expect((await send(workItem, headers as Record<string, string>)).status).toBe(status);
    expect(calls).toHaveLength(0);
  });

  test('refuses someone who reached the daily limit, without calling the model', async () => {
    const useDailyLimit = vi.fn(async () => false);
    const { send, calls } = await setup({ '/responses': responsesOk }, undefined, useDailyLimit);
    expect((await send(workItem)).status).toBe(429);
    expect(useDailyLimit).toHaveBeenCalledWith('user-1');
    expect(calls).toHaveLength(0);
  });

  test('refuses requests while the limit cannot be checked', async () => {
    const { send, calls, log } = await setup({ '/responses': responsesOk }, undefined, async () => { throw new Error('storage down'); });
    expect((await send(workItem)).status).toBe(503);
    expect(calls).toHaveLength(0);
    expect(log).toHaveBeenCalledWith('error', expect.any(String), expect.objectContaining({ userId: 'user-1' }));
  });

  test('does not count invalid requests', async () => {
    const useDailyLimit = vi.fn(async () => true);
    const { send } = await setup({}, undefined, useDailyLimit);
    await send('{');
    expect(useDailyLimit).not.toHaveBeenCalled();
  });

  test.each([
    ['invalid JSON', '{', 400],
    ['an empty title', { title: ' ', description: '' }, 400],
    ['a description over the limit', { title: 'x', description: 'a'.repeat(20_001) }, 400],
    ['an oversized body', { title: 'x', description: 'a'.repeat(200_000) }, 413],
  ])('rejects %s', async (_name, body, status) => {
    const { send, calls } = await setup({ '/responses': responsesOk });
    expect((await send(body)).status).toBe(status);
    expect(calls).toHaveLength(0);
  });
});
