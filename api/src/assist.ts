import { assistRequestSchema, RESULT_SCHEMAS, type Usage, type WorkItemFeature } from '@assist/shared';
import type { UseDailyLimit } from './dailyLimit';
import type { AskModel, ModelReply } from './foundry';
import { describeError, failure, forMembers, success, type Log, type VerifyCaller } from './http';
import { buildPrompt } from './prompt';
import { recordSafely } from './usage';

// Room for the longest allowed text, including characters that JSON writes as several.
const MAX_BODY_LENGTH = 150_000;
const MODEL_TIMEOUT_MS = 120_000;

interface Dependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  readonly modelFor: (feature: WorkItemFeature) => AskModel;
  readonly recordUsage: (feature: WorkItemFeature, usage: Usage | null) => Promise<void>;
  readonly log: Log;
}

/** Logs who, which feature, how long and how many tokens. Never logs work item text or model output. */
export function createAssistHandler({ verifyCaller, useDailyLimit, modelFor, recordUsage, log }: Dependencies) {
  return forMembers(verifyCaller, async (request, userId) => {
    if (Number(request.headers.get('content-length')) > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const body = await request.text();
    if (body.length > MAX_BODY_LENGTH) return failure(413, 'The work item is too long.');
    const parsed = assistRequestSchema.safeParse(parseJson(body));
    if (!parsed.success) return failure(400, 'The work item needs a title and must be within the length limit.');
    const { feature, workItem } = parsed.data;

    try {
      if (!(await useDailyLimit(userId))) return failure(429, 'You reached the daily limit.');
    } catch (error) {
      log('error', 'Daily limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The daily limit could not be checked. Try again shortly.');
    }

    const startedAt = Date.now();
    const details = () => ({ userId, feature, durationMs: Date.now() - startedAt });
    let reply: ModelReply;
    try {
      reply = await modelFor(feature)(buildPrompt(feature, workItem), AbortSignal.timeout(MODEL_TIMEOUT_MS));
    } catch (error) {
      log('error', 'Model request failed', { ...details(), ...describeError(error) });
      await recordSafely(() => recordUsage(feature, null), log);
      return failure(502, 'The AI service could not answer. Try again shortly.');
    }

    await recordSafely(() => recordUsage(feature, reply.usage), log);
    const result = RESULT_SCHEMAS[feature].safeParse(parseJson(reply.text));
    if (reply.truncated || !result.success) {
      log('error', 'Model answer was unusable', { ...details(), truncated: reply.truncated, ...reply.usage });
      return failure(502, 'The AI service gave an incomplete answer. Try again.');
    }
    log('info', 'Request completed', { ...details(), ...reply.usage });
    return success({ result: result.data, usage: reply.usage });
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
