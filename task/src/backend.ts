import { reviewPlanSchema, reviewStepReplySchema, type ReviewAnswer, type ReviewMode, type ReviewPlan, type ReviewStepRequest, type Usage } from '@assist/shared';
import { z } from 'zod';
import type { Environment } from './environment';

const TIMEOUT_MS = 180_000;
const OLD_BACKEND = 'The backend refused this review or gave an unexpected answer. If it is older than this task, deploy the newest backend.';
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: OLD_BACKEND,
  401: 'The backend did not accept the identity of this build.',
  404: 'The backend does not know this feature yet. Update it first.',
  502: 'The AI service could not answer. Its number of tokens per minute can be too low.',
  429: 'The daily limit for reviews or the monthly limit of the organization is reached.',
};

type Question = Pick<ReviewStepRequest, 'review' | 'findings'> & { readonly steps: readonly ReviewStepRequest['steps'][number][] };
export interface ReviewReply<M extends ReviewMode> {
  readonly result: ReviewAnswer<M>;
  readonly usage: Usage | null;
}
/** Asks the model one question about a pull request. */
export type AskReview = <M extends ReviewMode>(mode: M, question: Question) => Promise<ReviewReply<M>>;

export interface ReviewClient {
  /** When this repository wants reviews, and where else they may look. Fails when it wants none. */
  readonly getPlan: () => Promise<ReviewPlan>;
  readonly ask: AskReview;
}

const refusalSchema = z.object({ message: z.string().max(300) });
const readMessage = async (response: Response): Promise<string> =>
  refusalSchema.safeParse(await response.json().catch(() => null)).data?.message ?? 'Reviews are turned off here, or the account of this pipeline is not recognized.';

export function createReviewClient(backendUrl: string, { token, projectId, repositoryId }: Pick<Environment, 'token' | 'projectId' | 'repositoryId'>, fetchFn: typeof fetch = fetch): ReviewClient {
  const send = async (path: string, body?: unknown): Promise<unknown> => {
    const headers = { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) };
    const response = await fetchFn(new URL(path, backendUrl), {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 403) throw new Error(`Nothing was reviewed. ${await readMessage(response)}`);
    if (!response.ok) throw new Error(STATUS_MESSAGES[response.status] ?? `The backend answered ${response.status}.`);
    return response.json();
  };
  return {
    async getPlan() {
      const query = new URLSearchParams({ project: projectId, repository: repositoryId });
      return reviewPlanSchema.parse(await send(`/api/review/plan?${query}`));
    },
    async ask<M extends ReviewMode>(mode: M, question: Question) {
      const reply = reviewStepReplySchema(mode).safeParse(await send('/api/review/step', { ...question, mode, projectId, repositoryId }));
      if (!reply.success) throw new Error(OLD_BACKEND, { cause: reply.error });
      return reply.data as ReviewReply<M>;
    },
  };
}
