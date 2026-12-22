import { reviewStepReplySchema, type ReviewAnswer, type ReviewMode, type ReviewStepRequest, type Usage } from '@assist/shared';
import type { Environment } from './environment';

const TIMEOUT_MS = 180_000;
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'The backend did not accept the identity of this build.',
  403: 'Nothing was reviewed. Reviews are turned off for this project in the Foundry Assist settings, or the backend did not recognize the account of this pipeline. The log of the Function App says which.',
  404: 'The backend does not know this feature yet. Update it first.',
  429: 'The daily limit for reviews is reached.',
};

type Question = Pick<ReviewStepRequest, 'review' | 'findings'> & { readonly steps: readonly ReviewStepRequest['steps'][number][] };
export interface ReviewReply<M extends ReviewMode> {
  readonly result: ReviewAnswer<M>;
  readonly usage: Usage | null;
}
/** Asks the model one question about a pull request. */
export type AskReview = <M extends ReviewMode>(mode: M, question: Question) => Promise<ReviewReply<M>>;

export function createReviewClient(backendUrl: string, { token, projectId, repositoryId }: Pick<Environment, 'token' | 'projectId' | 'repositoryId'>, fetchFn: typeof fetch = fetch): AskReview {
  return async <M extends ReviewMode>(mode: M, question: Question) => {
    const response = await fetchFn(new URL('/api/review/step', backendUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...question, mode, projectId, repositoryId }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(STATUS_MESSAGES[response.status] ?? `The backend answered ${response.status}.`);
    return reviewStepReplySchema(mode).parse(await response.json()) as ReviewReply<M>;
  };
}
