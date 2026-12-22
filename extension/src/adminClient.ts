import { statusResponseSchema, usageResponseSchema, type StatusResponse, type UsageResponse } from '@assist/shared';
import type { z } from 'zod';
import { explainStatus, UNREACHABLE } from './backendClient';

interface AdminClientOptions {
  readonly backendUrl: string;
  readonly getToken: () => Promise<string>;
  readonly fetchFn?: typeof fetch;
}

export interface AdminClient {
  getStatus(): Promise<StatusResponse>;
  getUsage(): Promise<UsageResponse>;
}

export function createAdminClient({ backendUrl, getToken, fetchFn = fetch }: AdminClientOptions): AdminClient {
  const get = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const headers = { authorization: `Bearer ${await getToken()}` };
    const response = await fetchFn(new URL(path, backendUrl), { headers }).catch((error: unknown) => {
      throw new Error(UNREACHABLE, { cause: error });
    });
    if (!response.ok) throw new Error(explainStatus(response.status));
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new Error('The assistant sent an unexpected reply. Is the backend up to date?');
    return parsed.data;
  };
  return {
    getStatus: () => get('/api/status', statusResponseSchema),
    getUsage: () => get('/api/usage', usageResponseSchema),
  };
}
