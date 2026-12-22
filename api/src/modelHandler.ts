import type { Feature, Usage } from '@assist/shared';
import type { z } from 'zod';
import type { UseDailyLimit } from './dailyLimit';
import type { AskModel, ModelReply, Prompt } from './foundry';
import { describeError, failure, forMembers, success, type Log, type VerifyCaller } from './http';
import { recordSafely } from './usage';

const MODEL_TIMEOUT_MS = 120_000;

export interface ModelDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  readonly modelFor: (feature: Feature) => AskModel;
  readonly recordUsage: (feature: Feature, usage: Usage | null) => Promise<void>;
  readonly log: Log;
}

interface Job {
  readonly feature: Feature;
  readonly prompt: Prompt;
  readonly resultSchema: z.ZodType;
}
interface ModelEndpoint {
  readonly maxBodyLength: number;
  readonly tooLong: string;
  readonly invalid: string;
  /** Checks the request and says what to ask the model. Null means the request is invalid. */
  readonly prepare: (body: unknown) => Job | null;
}

/** Logs who, which feature, how long and how many tokens. Never logs input text or model output. */
export function createModelHandler(endpoint: ModelEndpoint, dependencies: ModelDependencies) {
  const { verifyCaller, useDailyLimit, modelFor, recordUsage, log } = dependencies;
  return forMembers(verifyCaller, async (request, userId) => {
    if (Number(request.headers.get('content-length')) > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const body = await request.text();
    if (body.length > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const job = endpoint.prepare(parseJson(body));
    if (!job) return failure(400, endpoint.invalid);
    const { feature, prompt, resultSchema } = job;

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
      reply = await modelFor(feature)(prompt, AbortSignal.timeout(MODEL_TIMEOUT_MS));
    } catch (error) {
      log('error', 'Model request failed', { ...details(), ...describeError(error) });
      await recordSafely(() => recordUsage(feature, null), log);
      return failure(502, 'The AI service could not answer. Try again shortly.');
    }

    await recordSafely(() => recordUsage(feature, reply.usage), log);
    const result = resultSchema.safeParse(parseJson(reply.text));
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
