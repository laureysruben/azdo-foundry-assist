import type { HttpResponseInit } from '@azure/functions';
import { summarizeRequestSchema, type StreamEvent, type SummarizeRequest } from '@assist/shared';
import type { UseDailyLimit } from './dailyLimit';
import type { StreamText } from './foundry';
import type { CallerResult } from './identity';
import { buildSummaryPrompt } from './prompt';

// Room for the longest allowed description, including characters that take several bytes.
const MAX_BODY_LENGTH = 100_000;

export type Log = (level: 'info' | 'error', message: string, details: Record<string, unknown>) => void;

interface IncomingRequest {
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

interface Dependencies {
  readonly verifyCaller: (token: string) => Promise<CallerResult>;
  readonly useDailyLimit: UseDailyLimit;
  readonly streamText: StreamText;
  readonly log: Log;
}

export function createSummarizeHandler({ verifyCaller, useDailyLimit, streamText, log }: Dependencies) {
  return async function handleSummarize(request: IncomingRequest): Promise<HttpResponseInit> {
    const token = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!token) return failure(401, 'Sign-in is required.');

    const caller = await verifyCaller(token);
    if (!caller.ok) {
      return caller.reason === 'unavailable'
        ? failure(503, 'Azure DevOps could not confirm your sign-in. Try again shortly.')
        : failure(401, 'Sign-in is required.');
    }

    if (Number(request.headers.get('content-length')) > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const body = await request.text();
    if (body.length > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const workItem = parseWorkItem(body);
    if (!workItem) return failure(400, 'The work item needs a title and must be within the length limit.');

    const { userId } = caller;
    try {
      if (!(await useDailyLimit(userId))) return failure(429, 'You reached the daily limit for summaries.');
    } catch (error) {
      log('error', 'Daily limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The daily limit could not be checked. Try again shortly.');
    }

    return {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
      body: toNdjsonStream((signal) => summarize(workItem, userId, signal, { streamText, log })),
    };
  };
}

function failure(status: number, message: string): HttpResponseInit {
  return { status, jsonBody: { message } };
}

function parseWorkItem(body: string): SummarizeRequest | null {
  try {
    return summarizeRequestSchema.safeParse(JSON.parse(body)).data ?? null;
  } catch {
    return null;
  }
}

/** Logs who, how long and how many tokens. Never logs work item text or model output. */
async function* summarize(
  workItem: SummarizeRequest,
  userId: string,
  signal: AbortSignal,
  { streamText, log }: Pick<Dependencies, 'streamText' | 'log'>,
): AsyncGenerator<StreamEvent> {
  const startedAt = Date.now();
  try {
    for await (const event of streamText(buildSummaryPrompt(workItem), signal)) {
      yield event;
      if (event.type === 'done') {
        log('info', 'Summary completed', { userId, durationMs: Date.now() - startedAt, truncated: event.truncated, ...event.usage });
      }
    }
  } catch (error) {
    if (signal.aborted) return;
    log('error', 'Summary failed', { userId, durationMs: Date.now() - startedAt, ...describeError(error) });
    yield { type: 'error', message: 'The AI service could not finish the summary. Try again shortly.' };
  }
}

/** Leaves out the message, because provider errors can quote the input. */
function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: 'unknown' };
  const { status, statusCode, code, requestID } = error as Error & { status?: number; statusCode?: number; code?: string; requestID?: string };
  return { error: error.constructor.name, status: status ?? statusCode, code, requestId: requestID };
}

function toNdjsonStream(start: (signal: AbortSignal) => AsyncGenerator<StreamEvent>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const events = start(abort.signal);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await events.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
    },
    cancel() {
      abort.abort();
    },
  });
}
