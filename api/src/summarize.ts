import { summarizeRequestSchema, type StreamEvent, type SummarizeRequest, type Usage } from '@assist/shared';
import type { UseDailyLimit } from './dailyLimit';
import type { StreamText } from './foundry';
import { describeError, failure, forMembers, type Log, type VerifyCaller } from './http';
import { buildSummaryPrompt } from './prompt';

// Room for the longest allowed description, including characters that take several bytes.
const MAX_BODY_LENGTH = 100_000;

interface Dependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  readonly streamText: StreamText;
  readonly recordUsage: (usage: Usage | null) => Promise<void>;
  readonly log: Log;
}

export function createSummarizeHandler({ verifyCaller, useDailyLimit, streamText, recordUsage, log }: Dependencies) {
  return forMembers(verifyCaller, async (request, userId) => {
    if (Number(request.headers.get('content-length')) > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const body = await request.text();
    if (body.length > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const workItem = parseWorkItem(body);
    if (!workItem) return failure(400, 'The work item needs a title and must be within the length limit.');

    try {
      if (!(await useDailyLimit(userId))) return failure(429, 'You reached the daily limit for summaries.');
    } catch (error) {
      log('error', 'Daily limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The daily limit could not be checked. Try again shortly.');
    }

    return {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' },
      body: toNdjsonStream((signal) => summarize(workItem, userId, signal, { streamText, recordUsage, log })),
    };
  });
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
  { streamText, recordUsage, log }: Pick<Dependencies, 'streamText' | 'recordUsage' | 'log'>,
): AsyncGenerator<StreamEvent> {
  const startedAt = Date.now();
  try {
    for await (const event of streamText(buildSummaryPrompt(workItem), signal)) {
      if (event.type === 'done') {
        // Before the last event, because the host may stop the function once the reply is complete.
        await recordUsage(event.usage).catch((error: unknown) => log('error', 'Usage was not recorded', describeError(error)));
        log('info', 'Summary completed', { userId, durationMs: Date.now() - startedAt, truncated: event.truncated, ...event.usage });
      }
      yield event;
    }
  } catch (error) {
    if (signal.aborted) return;
    log('error', 'Summary failed', { userId, durationMs: Date.now() - startedAt, ...describeError(error) });
    yield { type: 'error', message: 'The AI service could not finish the summary. Try again shortly.' };
  }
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
