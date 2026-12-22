import { reviewPlanSchema, reviewStepReplySchema, type ReviewAnswer, type ReviewMode, type ReviewPlan, type ReviewStepRequest, type Usage } from '@assist/shared';
import type { Environment } from './environment';

const TIMEOUT_MS = 180_000;
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'The backend did not accept the identity of this build.',
  403: 'Nothing was reviewed. Reviews are turned off for this project or repository in the Foundry Assist settings, or the backend did not recognize the account of this pipeline. The log of the Function App says which.',
  404: 'The backend does not know this feature yet. Update it first.',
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

export function createReviewClient(backendUrl: string, { token, projectId, repositoryId }: Pick<Environment, 'token' | 'projectId' | 'repositoryId'>, fetchFn: typeof fetch = fetch): ReviewClient {
  const send = async (path: string, body?: unknown): Promise<unknown> => {
    const headers = { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) };
    const response = await fetchFn(new URL(path, backendUrl), {
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(STATUS_MESSAGES[response.status] ?? `The backend answered ${response.status}.`);
    return response.json();
  };
  return {
    async getPlan() {
      const query = new URLSearchParams({ project: projectId, repository: repositoryId });
      return reviewPlanSchema.parse(await send(`/api/review/plan?${query}`));
    },
    async ask<M extends ReviewMode>(mode: M, question: Question) {
      return reviewStepReplySchema(mode).parse(await send('/api/review/step', { ...question, mode, projectId, repositoryId })) as ReviewReply<M>;
    },
  };
}
