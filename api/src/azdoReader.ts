import { z } from 'zod';
import type { Caller } from './http';

const TIMEOUT_MS = 10_000;
const API_VERSION = '7.1';

interface ReadOptions {
  readonly query?: Readonly<Record<string, string>>;
  /** Some searches take their question as a body. They still only read. */
  readonly body?: unknown;
  readonly host?: 'dev.azure.com' | 'almsearch.dev.azure.com';
}
export type Read = <T>(path: string, schema: z.ZodType<T>, options?: ReadOptions) => Promise<T>;
export type ReadAs = (caller: Pick<Caller, 'token'>) => Read;

/** Reads from Azure DevOps with the caller's own token, so nobody sees more than they already can. */
export function createAzdoReader(organization: string, fetchFn: typeof fetch = fetch): ReadAs {
  return ({ token }) => async (path, schema, { query = {}, body, host = 'dev.azure.com' } = {}) => {
    const url = `https://${host}/${encodeURIComponent(organization)}/${path}?${new URLSearchParams({ ...query, 'api-version': API_VERSION })}`;
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200) throw Object.assign(new Error('Azure DevOps refused to read this'), { status: response.status });
    return schema.parse(await response.json());
  };
}

const contentSchema = z.object({ content: z.string().default('') });
export const readFile = async (read: Read, projectId: string, repositoryId: string, path: string, maxLength: number): Promise<string> => {
  const query = { path, includeContent: 'true', $format: 'json' };
  return (await read(`${projectId}/_apis/git/repositories/${encodeURIComponent(repositoryId)}/items`, contentSchema, { query })).content.slice(0, maxLength);
};
