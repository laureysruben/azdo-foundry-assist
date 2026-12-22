import { RESULT_SCHEMAS, usageSchema, type AssistReply, type Feedback, type WorkItemFeature, type WorkItemText } from '@assist/shared';
import { z } from 'zod';

interface AssistOptions<F extends WorkItemFeature> {
  readonly backendUrl: string;
  readonly token: string;
  readonly feature: F;
  readonly workItem: WorkItemText;
  readonly signal?: AbortSignal;
  readonly fetchFn?: typeof fetch;
}

const TRY_AGAIN = 'The assistant is not available right now. Try again shortly.';
const STATUS_MESSAGES: Readonly<Record<number, string>> = {
  400: 'This work item has no title, or its text is too long.',
  401: 'Your sign-in was not accepted. Refresh the page and try again.',
  404: 'The backend does not know this feature yet. Ask an admin to update it.',
  413: 'This work item is too long.',
  429: 'You reached the daily limit. It resets at midnight UTC.',
  502: 'The AI service could not answer. Try again.',
};

export const UNREACHABLE = 'Could not reach the assistant. Check your connection or ask an admin.';
export const explainStatus = (status: number): string => STATUS_MESSAGES[status] ?? TRY_AGAIN;

export async function requestAssist<F extends WorkItemFeature>(options: AssistOptions<F>): Promise<AssistReply<F>> {
  const { backendUrl, token, feature, workItem, signal, fetchFn = fetch } = options;
  const response = await fetchFn(new URL('/api/assist', backendUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ feature, workItem }),
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    throw new Error(UNREACHABLE, { cause: error });
  });
  if (!response.ok) throw new Error(explainStatus(response.status));
  const schema = z.object({ result: RESULT_SCHEMAS[feature], usage: usageSchema.nullable() });
  const parsed = schema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error('The assistant sent an unexpected reply.');
  return parsed.data as AssistReply<F>;
}

/** Counting is a bonus: when it fails, the user's own work must go on without a message. */
export async function sendFeedback(backendUrl: string, token: string, feedback: Feedback, fetchFn: typeof fetch = fetch): Promise<void> {
  await fetchFn(new URL('/api/feedback', backendUrl), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(feedback),
  }).catch(() => undefined);
}
