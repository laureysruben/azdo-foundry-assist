import { z } from 'zod';

const API_VERSION = '7.1';

export interface AzdoOptions {
  readonly organization: string;
  readonly getToken: () => Promise<string>;
  readonly fetchFn?: typeof fetch;
}
interface CallOptions {
  readonly method?: string;
  readonly query?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly contentType?: string;
}
/** Calls Azure DevOps with the signed-in user's own permissions. */
export type CallAzdo = <T>(path: string, schema: z.ZodType<T>, options?: CallOptions) => Promise<T>;

export class AzdoError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export const rootOf = (organization: string): string => `https://dev.azure.com/${encodeURIComponent(organization)}`;

export function createAzdoApi({ organization, getToken, fetchFn = fetch }: AzdoOptions): CallAzdo {
  return async (path, schema, { method = 'GET', query = {}, body, contentType = 'application/json' } = {}) => {
    const authorization = `Bearer ${await getToken()}`;
    const response = await fetchFn(`${rootOf(organization)}/${path}?${new URLSearchParams({ ...query, 'api-version': API_VERSION })}`, {
      method,
      headers: { accept: 'application/json', authorization, ...(body === undefined ? {} : { 'content-type': contentType }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const reply: unknown = await response.json().catch(() => null); // some calls answer without content
    if (response.ok) return schema.parse(reply);
    throw new AzdoError(z.object({ message: z.string() }).safeParse(reply).data?.message ?? `Azure DevOps refused the request (${response.status}).`, response.status);
  };
}
