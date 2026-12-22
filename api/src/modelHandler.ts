import type { Feature, Usage } from '@assist/shared';
import type { z } from 'zod';
import type { UseDailyLimit } from './dailyLimit';
import type { AskModel, ModelReply, Prompt } from './foundry';
import { describeError, failure, forMembers, parseJson, success, type Log, type VerifyCaller } from './http';
import type { Authorize, Decision } from './policy';
import { recordSafely } from './usage';

const MODEL_TIMEOUT_MS = 120_000;

export interface ModelDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  /** Decides whether this caller may use the feature in the project, and with which model and limit. */
  readonly authorize: Authorize;
  readonly modelFor: (deployment: string) => AskModel;
  readonly recordUsage: (feature: Feature, deployment: string, usage: Usage | null) => Promise<void>;
  readonly log: Log;
}

interface Job {
  readonly feature: Feature;
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly isFollowUp?: boolean;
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
  const { verifyCaller, authorize, useDailyLimit, modelFor, recordUsage, log } = dependencies;
  return forMembers(verifyCaller, async (request, caller) => {
    const { userId } = caller;
    if (Number(request.headers.get('content-length')) > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const body = await request.text();
    if (body.length > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const job = endpoint.prepare(parseJson(body));
    if (!job) return failure(400, endpoint.invalid);
    const { feature, projectId, repositoryId, isFollowUp, prompt, resultSchema } = job;

    let decision: Decision;
    try {
      decision = await authorize(caller, feature, projectId, repositoryId);
    } catch (error) {
      log('error', 'Access check failed', { userId, feature, ...describeError(error) });
      return failure(503, 'Your access could not be checked. Try again shortly.');
    }
    if (!decision.ok) {
      // The first part of the descriptor says what kind of account it is, for example a pipeline.
      log('info', 'Request refused', { userId, feature, projectId, repositoryId, reason: decision.reason, accountType: caller.descriptor.split(';')[0] });
      return failure(403, 'This feature is turned off here or not available to you.');
    }
    const { deployment, dailyLimit } = decision;

    try {
      if (!(await useDailyLimit(userId, dailyLimit, isFollowUp))) return failure(429, 'You reached the daily limit.');
    } catch (error) {
      log('error', 'Daily limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The daily limit could not be checked. Try again shortly.');
    }

    const startedAt = Date.now();
    const details = () => ({ userId, feature, deployment, durationMs: Date.now() - startedAt });
    let reply: ModelReply;
    try {
      reply = await modelFor(deployment)(prompt, AbortSignal.timeout(MODEL_TIMEOUT_MS));
    } catch (error) {
      log('error', 'Model request failed', { ...details(), ...describeError(error) });
      await recordSafely(() => recordUsage(feature, deployment, null), log);
      return failure(502, 'The AI service could not answer. Try again shortly.');
    }

    await recordSafely(() => recordUsage(feature, deployment, reply.usage), log);
    const result = resultSchema.safeParse(parseJson(reply.text));
    if (reply.truncated || !result.success) {
      log('error', 'Model answer was unusable', { ...details(), truncated: reply.truncated, ...reply.usage });
      return failure(502, 'The AI service gave an incomplete answer. Try again.');
    }
    log('info', 'Request completed', { ...details(), ...reply.usage });
    return success({ result: result.data, usage: reply.usage });
  });
}
