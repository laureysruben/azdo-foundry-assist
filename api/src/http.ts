import type { HttpResponseInit } from '@azure/functions';
import type { CallerResult } from './identity';

export type Log = (level: 'info' | 'error', message: string, details: Record<string, unknown>) => void;
export type VerifyCaller = (token: string) => Promise<CallerResult>;

export interface IncomingRequest {
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
}

type AuthenticatedHandler = (request: IncomingRequest, userId: string) => Promise<HttpResponseInit>;

/** Runs the handler only for signed-in members of the configured organization. */
export function forMembers(verifyCaller: VerifyCaller, handler: AuthenticatedHandler) {
  return async (request: IncomingRequest): Promise<HttpResponseInit> => {
    const token = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!token) return failure(401, 'Sign-in is required.');
    const caller = await verifyCaller(token);
    if (caller.ok) return handler(request, caller.userId);
    return caller.reason === 'unavailable'
      ? failure(503, 'Azure DevOps could not confirm your sign-in. Try again shortly.')
      : failure(401, 'Sign-in is required.');
  };
}

export function failure(status: number, message: string): HttpResponseInit {
  return { status, headers: { 'cache-control': 'no-store' }, jsonBody: { message } };
}

export function success(body: unknown): HttpResponseInit {
  return { status: 200, headers: { 'cache-control': 'no-store' }, jsonBody: body };
}

/** Leaves out the message, because provider errors can quote the input. */
export function describeError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: 'unknown' };
  const { status, statusCode, code, requestID } = error as Error & {
    status?: number;
    statusCode?: number;
    code?: string;
    requestID?: string;
  };
  return { error: error.constructor.name, status: status ?? statusCode, code, requestId: requestID };
}
