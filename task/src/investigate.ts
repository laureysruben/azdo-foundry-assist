import { MAX_LOOKUP_LENGTH, MAX_LOOKUPS_LENGTH, MAX_REQUESTS_PER_STEP, type ReviewRequest, type ReviewResult, type ReviewStep } from '@assist/shared';
import type { AskReview } from './backend';
import type { RunLookup } from './lookups';

const MAX_DURATION_MS = 10 * 60_000;
const MAX_TOKENS = 800_000;

export interface Investigation {
  readonly result: ReviewResult;
  readonly lookups: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** True when the model wanted to look further but reached a limit. */
  readonly stoppedEarly: boolean;
}
interface InvestigateOptions {
  readonly ask: AskReview;
  readonly review: ReviewRequest;
  /** Null when the code is not available. */
  readonly runLookup: RunLookup | null;
  readonly maxSteps: number;
  readonly now?: () => number;
}

/** Lets the model look around in the code, then answer, then check its own findings. */
export async function investigate({ ask, review, runLookup, maxSteps, now = Date.now }: InvestigateOptions): Promise<Investigation> {
  const startedAt = now();
  const steps: ReviewStep[] = [];
  let [inputTokens, outputTokens] = [0, 0];
  const askAndCount: AskReview = async (mode, question) => {
    const reply = await ask(mode, question);
    inputTokens += reply.usage?.inputTokens ?? 0;
    outputTokens += reply.usage?.outputTokens ?? 0;
    return reply;
  };
  const hasRoom = () => {
    const length = steps.flatMap(({ results }) => results).reduce((sum, text) => sum + text.length, 0);
    return steps.length < maxSteps && length + MAX_REQUESTS_PER_STEP * MAX_LOOKUP_LENGTH <= MAX_LOOKUPS_LENGTH && inputTokens < MAX_TOKENS && now() - startedAt < MAX_DURATION_MS;
  };

  let result: ReviewResult | null = null;
  while (!result && runLookup && hasRoom()) {
    const { result: answer } = await askAndCount('investigate', { review, steps, findings: [] });
    const requests = answer.requests.slice(0, MAX_REQUESTS_PER_STEP);
    if (requests.length === 0) result = answer;
    else steps.push({ requests, results: await Promise.all(requests.map(runLookup)) });
  }
  const stoppedEarly = !result && steps.length > 0;
  result ??= (await askAndCount('finish', { review, steps, findings: [] })).result;

  const checked = await dropDisproved(askAndCount, review, steps, result);
  return { result: checked, lookups: steps.reduce((sum, { requests }) => sum + requests.length, 0), inputTokens, outputTokens, stoppedEarly };
}

const MAX_FINDINGS = 100;

/** Keeps only what a second look confirms. A finding without a verdict counts as not confirmed. */
async function dropDisproved(ask: AskReview, review: ReviewRequest, steps: readonly ReviewStep[], result: ReviewResult): Promise<ReviewResult> {
  const findings = result.comments.slice(0, MAX_FINDINGS);
  if (findings.length === 0) return result;
  const { result: { verdicts } } = await ask('verify', { review, steps, findings });
  const confirmed = new Set(verdicts.filter(({ correct }) => correct).map(({ finding }) => finding));
  return { ...result, comments: findings.filter((_finding, index) => confirmed.has(index)) };
}
