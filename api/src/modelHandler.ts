import type { Feature, Usage } from '@assist/shared';
import type { z } from 'zod';
import type { UseDailyLimit } from './dailyLimit';
import type { AskModel, Prompt } from './foundry';
import { describeError, failure, forMembers, parseJson, success, type Caller, type Log, type VerifyCaller } from './http';
import type { Authorize, Decision } from './policy';
import { recordSafely, type Place } from './usage';

/** A review that has started may finish past the monthly limit, so that its tokens were not spent for nothing. */
const FOLLOW_UP_MARGIN = 1.05;
/** A rough estimate, only used until the real number is known. */
const CHARACTERS_PER_TOKEN = 4;
const TOKENS_PER_ANSWER = 4_000;
const MODEL_TIMEOUT_MS = 120_000;
/** Azure ends a request without an answer after 230 seconds. */
const TOTAL_TIMEOUT_MS = 210_000;

export interface ModelDependencies {
  readonly verifyCaller: VerifyCaller;
  readonly useDailyLimit: UseDailyLimit;
  /** Decides whether this caller may use the feature in the project, and with which model and limit. */
  readonly authorize: Authorize;
  readonly modelFor: (deployment: string) => AskModel;
  readonly recordUsage: (feature: Feature, deployment: string, usage: Usage | null, place: Place, reserved: number) => Promise<void>;
  /** Takes tokens from the month of the organization. False when its limit is reached. */
  readonly reserveTokens: (tokens: number, limit: number) => Promise<boolean>;
  readonly releaseTokens: (tokens: number) => Promise<void>;
  readonly log: Log;
}

/** Asks the model one question and checks that the answer has the right form. */
export type AskFor = <T>(prompt: Prompt, schema: z.ZodType<T>, timeoutMs?: number) => Promise<T>;
export class UnusableAnswer extends Error {}

interface Job {
  readonly feature: Feature;
  readonly projectId: string;
  readonly repositoryId?: string;
  readonly isFollowUp?: boolean;
  /** Can ask the model several times. What it returns goes to the caller, together with the tokens used. */
  readonly answer: (ask: AskFor, caller: Caller) => Promise<Readonly<Record<string, unknown>>>;
}
interface ModelEndpoint {
  readonly maxBodyLength: number;
  readonly tooLong: string;
  readonly invalid: string;
  /** Checks the request and says what to ask the model. Null means the request is invalid. */
  readonly prepare: (body: unknown) => Job | null;
}

/** The model did nothing, so it costs nothing. After a timeout or a server error that is not certain, and the reserved tokens stay. */
function isRefusal(error: unknown): boolean {
  const { status } = describeError(error);
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** Logs who, which feature, how long and how many tokens. Never logs input text or model output. */
export function createModelHandler(endpoint: ModelEndpoint, dependencies: ModelDependencies) {
  const { verifyCaller, authorize, useDailyLimit, modelFor, recordUsage, reserveTokens, releaseTokens, log } = dependencies;
  return forMembers(verifyCaller, async (request, caller) => {
    const { userId } = caller;
    if (Number(request.headers.get('content-length')) > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const body = await request.text();
    if (body.length > endpoint.maxBodyLength) return failure(413, endpoint.tooLong);
    const job = endpoint.prepare(parseJson(body));
    if (!job) return failure(400, endpoint.invalid);
    const { feature, projectId, repositoryId, isFollowUp, answer } = job;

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
    const { deployment, dailyLimit, monthlyTokens } = decision;
    const reserved = Math.ceil(body.length / CHARACTERS_PER_TOKEN) + TOKENS_PER_ANSWER;

    try {
      if (!(await reserveTokens(reserved, isFollowUp ? monthlyTokens * FOLLOW_UP_MARGIN : monthlyTokens))) {
        log('error', 'Monthly token limit reached', { monthlyTokens });
        return failure(429, 'The organization reached its monthly limit.');
      }
      if (!(await useDailyLimit(userId, dailyLimit, isFollowUp))) {
        await releaseTokens(reserved);
        return failure(429, 'You reached the daily limit.');
      }
    } catch (error) {
      log('error', 'Limit check failed', { userId, ...describeError(error) });
      return failure(503, 'The limits could not be checked. Try again shortly.');
    }

    const startedAt = Date.now();
    const overall = AbortSignal.timeout(TOTAL_TIMEOUT_MS);
    let usage: Usage | null = null;
    let isAllCounted = true;
    const askModel = modelFor(deployment);
    const ask: AskFor = async (prompt, schema, timeoutMs = MODEL_TIMEOUT_MS) => {
      const reply = await askModel(prompt, AbortSignal.any([overall, AbortSignal.timeout(Math.min(timeoutMs, MODEL_TIMEOUT_MS))])).catch((error: unknown) => {
        isAllCounted &&= isRefusal(error);
        throw error;
      });
      isAllCounted &&= reply.usage !== null;
      if (reply.usage) usage = { inputTokens: (usage?.inputTokens ?? 0) + reply.usage.inputTokens, outputTokens: (usage?.outputTokens ?? 0) + reply.usage.outputTokens };
      const result = schema.safeParse(parseJson(reply.text));
      if (reply.truncated || !result.success) throw new UnusableAnswer(reply.truncated ? 'cut off' : 'wrong form');
      return result.data;
    };
    const details = () => ({ userId, feature, deployment, durationMs: Date.now() - startedAt, ...usage });
    try {
      const result = await answer(ask, caller);
      log('info', 'Request completed', details());
      return success({ ...result, usage });
    } catch (error) {
      if (error instanceof UnusableAnswer) {
        log('error', 'Model answer was unusable', { ...details(), problem: error.message });
        return failure(502, 'The AI service gave an incomplete answer. Try again.');
      }
      log('error', 'Model request failed', { ...details(), ...describeError(error) });
      return failure(502, 'The AI service could not answer. Try again shortly.');
    } finally {
      await recordSafely(() => recordUsage(feature, deployment, usage, { projectId, ...(repositoryId ? { repositoryId } : {}) }, isAllCounted ? reserved : 0), log);
    }
  });
}
