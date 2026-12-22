import { reviewResultSchema, type ReviewRequest, type ReviewResult } from '@assist/shared';
import { z } from 'zod';
import type { Environment } from './environment';

const TIMEOUT_MS = 180_000;
const replySchema = z.object({ result: reviewResultSchema });
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  401: 'The backend did not accept the identity of this build.',
  403: 'Nothing was reviewed. Reviews are turned off for this project in the Foundry Assist settings, or the backend did not recognize the account of this pipeline. The log of the Function App says which.',
  404: 'The backend does not know this feature yet. Update it first.',
  429: 'The daily limit for reviews is reached.',
};

export type AskForReview = (request: ReviewRequest) => Promise<ReviewResult>;

export function createReviewClient(backendUrl: string, { token, projectId }: Pick<Environment, 'token' | 'projectId'>, fetchFn: typeof fetch = fetch): AskForReview {
  return async (request) => {
    const response = await fetchFn(new URL('/api/review', backendUrl), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ...request, projectId }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(STATUS_MESSAGES[response.status] ?? `The backend answered ${response.status}.`);
    return replySchema.parse(await response.json()).result;
  };
}
