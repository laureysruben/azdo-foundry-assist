import { accessReplySchema, RESULT_SCHEMAS, sourceSchema, usageSchema, type AssistReply, type Feature, type Feedback, type WorkItemFeature, type WorkItemText } from '@assist/shared';
import { z } from 'zod';

interface AssistOptions<F extends WorkItemFeature> {
  readonly backendUrl: string;
  readonly token: string;
  readonly feature: F;
  readonly projectId: string;
  readonly workItem: WorkItemText;
  /** 0 for a work item that was never saved. */
  readonly workItemId: number;
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
}

const TRY_AGAIN = 'The assistant is not available right now. Try again shortly.';
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'This work item has no title, or its text is too long.',
  401: 'Your sign-in was not accepted. Refresh the page and try again.',
  403: 'This feature is turned off here or not available to you. Ask an admin.',
  404: 'The backend does not know this feature yet. Ask an admin to update it.',
  413: 'This work item is too long.',
  429: 'You reached your daily limit, which resets at midnight UTC, or the organization reached its monthly limit.',
  502: 'The AI service could not answer. Try again.',
};

export const UNREACHABLE = 'Could not reach the assistant. Check your connection or ask an admin.';
export const explainStatus = (status: number): string => STATUS_MESSAGES[status] ?? TRY_AGAIN;

export async function requestAssist<F extends WorkItemFeature>(options: AssistOptions<F>): Promise<AssistReply<F>> {
  const { backendUrl, token, feature, projectId, workItem, workItemId, signal, fetchFn = fetch } = options;
  const response = await fetchFn(new URL('/api/assist', backendUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ feature, projectId, workItem, workItemId }),
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    throw new Error(UNREACHABLE, { cause: error });
  });
  if (!response.ok) throw new Error(explainStatus(response.status));
  const schema = z.object({ result: RESULT_SCHEMAS[feature], usage: usageSchema.nullable(), sources: z.array(sourceSchema).default([]), problems: z.array(z.string()).default([]) });
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('The assistant sent an unexpected reply.');
  return parsed.data as AssistReply<F>;
}

/** The features this person can use in the project. The backend checks this again for every request. */
export async function getAccess(backendUrl: string, token: string, projectId: string, repositoryId?: string, fetchFn: typeof fetch = fetch): Promise<readonly Feature[]> {
  const url = new URL(`/api/access?${new URLSearchParams({ project: projectId, ...(repositoryId ? { repository: repositoryId } : {}) })}`, backendUrl);
  const response = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(explainStatus(response.status));
  return accessReplySchema.parse(await response.json()).features;
}

/** Counting is a bonus: when it fails, the user's own work must go on without a message. */
export async function sendFeedback(backendUrl: string, token: string, feedback: Feedback, fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn(new URL('/api/feedback', backendUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(feedback),
  }).catch(() => undefined);
}
