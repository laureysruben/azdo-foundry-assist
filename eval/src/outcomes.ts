import { z } from 'zod';
import { COMMENT_PROPERTY, SUMMARY_KEY } from '../../task/src/pullRequest';

const API_VERSION = '7.1';
const PULL_REQUESTS = 50;

const pullRequestsSchema = z.object({ value: z.array(z.object({ pullRequestId: z.number() })) });
const threadsSchema = z.object({
  value: z.array(
    z.object({
      status: z.string().nullish(),
      isDeleted: z.boolean().nullish(),
      comments: z.array(z.object({ isDeleted: z.boolean().nullish() })).nullish(),
      properties: z.record(z.string(), z.object({ $value: z.unknown() })).nullish(),
    }),
  ),
});

export interface CommentOutcomes {
  readonly pullRequests: number;
  /** "Resolved" on screen, "fixed" in the API. */
  readonly useful: number;
  /** "Won't fix" on screen. The API also knows "byDesign". */
  readonly notUseful: number;
  /** Closed without saying why. */
  readonly closed: number;
  readonly open: number;
}

/** Looks at how people resolved the task's comments in recently completed pull requests. */
export async function countOutcomes(repositoryUrl: string, token: string, fetchFn: typeof fetch = fetch): Promise<CommentOutcomes> {
  const get = async <T>(path: string, schema: z.ZodType<T>, query: Record<string, string> = {}): Promise<T> => {
    const response = await fetchFn(`${repositoryUrl}/${path}?${new URLSearchParams({ ...query, 'api-version': API_VERSION })}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      redirect: 'manual',
    });
    if (response.status !== 200) throw new Error(`Azure DevOps answered ${response.status}. Check the names and your access.`);
    return schema.parse(await response.json());
  };

  const { value } = await get('pullrequests', pullRequestsSchema, { 'searchCriteria.status': 'completed', $top: String(PULL_REQUESTS) });
  const statuses: string[] = [];
  for (const { pullRequestId } of value) {
    const threads = await get(`pullRequests/${pullRequestId}/threads`, threadsSchema);
    const own = threads.value.filter(({ isDeleted, comments, properties }) => {
      if (isDeleted || comments?.[0]?.isDeleted) return false;
      const key = properties?.[COMMENT_PROPERTY]?.$value;
      return typeof key === 'string' && key !== SUMMARY_KEY;
    });
    statuses.push(...own.map(({ status }) => status ?? 'unknown'));
  }
  const count = (...names: string[]) => statuses.filter((status) => names.includes(status)).length;
  const [useful, notUseful, closed] = [count('fixed'), count('wontFix', 'byDesign'), count('closed')];
  return { pullRequests: value.length, useful, notUseful, closed, open: statuses.length - useful - notUseful - closed };
}
