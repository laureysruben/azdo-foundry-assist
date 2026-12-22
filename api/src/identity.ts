import { z } from 'zod';

const LOOKUP_TIMEOUT_MS = 10_000;
const ANONYMOUS_USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const SYSTEM_DESCRIPTOR_PREFIX = 'System:';

const connectionDataSchema = z.object({
  authenticatedUser: z.object({ id: z.string().min(1), descriptor: z.string().min(1), providerDisplayName: z.string().nullish() }),
});

export interface Identity {
  readonly userId: string;
  readonly name: string;
  readonly descriptor: string;
}
export type CallerResult =
  | ({ readonly ok: true } & Identity)
  | { readonly ok: false; readonly reason: 'unauthorized' | 'unavailable' };

const UNAUTHORIZED: CallerResult = { ok: false, reason: 'unauthorized' };
const UNAVAILABLE: CallerResult = { ok: false, reason: 'unavailable' };

interface VerifyCallerOptions {
  readonly token: string;
  readonly organization: string;
  readonly fetchFn?: typeof fetch;
}

/**
 * Asks Azure DevOps who owns the token.
 *
 * A 200 response does not prove that the token is valid: organizations with public
 * projects answer invalid tokens with 200 and the anonymous identity.
 */
export async function verifyCaller({ token, organization, fetchFn = fetch }: VerifyCallerOptions): Promise<CallerResult> {
  if (!token) return UNAUTHORIZED;

  const url = `https://dev.azure.com/${encodeURIComponent(organization)}/_apis/connectionData?api-version=7.1-preview.1`;
  try {
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (response.status === 429 || response.status >= 500) return UNAVAILABLE;
    if (response.status !== 200 || !response.headers.get('content-type')?.includes('application/json')) return UNAUTHORIZED;
    return identify(await response.json());
  } catch {
    return UNAVAILABLE;
  }
}

function identify(body: unknown): CallerResult {
  const parsed = connectionDataSchema.safeParse(body);
  if (!parsed.success) return UNAUTHORIZED;
  const { id, descriptor, providerDisplayName } = parsed.data.authenticatedUser;
  if (id === ANONYMOUS_USER_ID || descriptor.startsWith(SYSTEM_DESCRIPTOR_PREFIX)) return UNAUTHORIZED;
  return { ok: true, userId: id, name: providerDisplayName ?? '', descriptor };
}
