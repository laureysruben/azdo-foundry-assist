import { streamEventSchema, type StreamEvent, type SummarizeRequest } from '@assist/shared';

interface SummaryRequestOptions {
  readonly backendUrl: string;
  readonly token: string;
  readonly workItem: SummarizeRequest;
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
}

const TRY_AGAIN = 'The assistant is not available right now. Try again shortly.';
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'This work item has no title, or its text is too long.',
  401: 'Your sign-in was not accepted. Refresh the page and try again.',
  413: 'This work item is too long to summarize.',
  429: 'You reached the daily limit for AI summaries. It resets at midnight UTC.',
};

export const UNREACHABLE = 'Could not reach the assistant. Check your connection or ask an admin.';
export const explainStatus = (status: number): string => STATUS_MESSAGES[status] ?? TRY_AGAIN;

export async function* requestSummary(options: SummaryRequestOptions): AsyncGenerator<StreamEvent> {
  const response = await post(options);
  if (!response.ok || !response.body) throw new Error(explainStatus(response.status));

  for await (const line of readLines(response.body)) {
    const event = parseEvent(line);
    if (event.type === 'error') throw new Error(event.message);
    yield event;
    if (event.type === 'done') return;
  }
  throw new Error('The connection was interrupted. Try again.');
}

async function post({ backendUrl, token, workItem, signal, fetchFn = fetch }: SummaryRequestOptions): Promise<Response> {
  try {
    return await fetchFn(new URL('/api/summarize', backendUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(workItem),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new Error(UNREACHABLE, { cause: error });
  }
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = done ? '' : (lines.pop() ?? '');
      yield* lines.filter((line) => line.trim() !== '');
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => undefined); // already closed or aborted
  }
}

function parseEvent(line: string): StreamEvent {
  try {
    return streamEventSchema.parse(JSON.parse(line));
  } catch (error) {
    throw new Error('The assistant sent an unexpected reply.', { cause: error });
  }
}
