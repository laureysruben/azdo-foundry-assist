import { expect, test, vi } from 'vitest';
import { requestSummary } from '../src/backendClient';

const encoder = new TextEncoder();
const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); },
});
const collect = async (response: () => Promise<Response>) => {
  const fetchFn = vi.fn<typeof fetch>(response);
  const events = [];
  for await (const e of requestSummary({ backendUrl: 'https://api.test', token: 't', workItem: { title: 'A', description: '' }, fetchFn })) events.push(e);
  return { events, fetchFn };
};
const DONE = '{"type":"done","usage":null,"truncated":false}\n';

test('reads events even when lines and characters are split across chunks', async () => {
  const bytes = encoder.encode(`{"type":"delta","text":"café"}\n${DONE}`);
  const split = bytes.indexOf(0xc3) + 1; // in the middle of "é"
  const { events, fetchFn } = await collect(async () => new Response(streamOf(bytes.slice(0, split), bytes.slice(split))));
  expect(events[0]).toEqual({ type: 'delta', text: 'café' });
  expect(events).toHaveLength(2);
  expect(String(fetchFn.mock.calls[0]![0])).toBe('https://api.test/api/summarize');
});

test.each([[401, /sign/i], [413, /too long/i], [429, /limit/i], [400, /too long|title/i], [503, /try again/i], [500, /try again/i]])(
  'explains status %i', async (status, message) => {
    await expect(collect(async () => new Response('', { status }))).rejects.toThrow(message);
  });

test('explains that the backend cannot be reached', async () => {
  await expect(collect(async () => { throw new TypeError('Failed to fetch'); })).rejects.toThrow(/reach/i);
});

test('reports a connection that ends early', async () => {
  await expect(collect(async () => new Response('{"type":"delta","text":"Half"}\n'))).rejects.toThrow(/interrupted/i);
});

test('reports a malformed reply', async () => {
  await expect(collect(async () => new Response('<html>\n'))).rejects.toThrow(/unexpected/i);
});

test('passes on an error sent by the backend', async () => {
  await expect(collect(async () => new Response('{"type":"error","message":"Model failed."}\n'))).rejects.toThrow('Model failed.');
});
