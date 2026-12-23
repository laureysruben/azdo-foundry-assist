import { COMMENT_PROPERTY, commentAuthorSchema, fieldToText, isBuildAccount, type ReviewContext } from '@assist/shared';
import { z } from 'zod';
import type { Environment } from './environment';

const API_VERSION = '7.1';
const MAX_FILE_BYTES = 300_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** Marks the threads this task made. */
const ACTIVE = 1;
const CLOSED = 4;
const TEXT_COMMENT = 1;
const MAX_WORK_ITEMS = 5;
const MAX_FIELD_LENGTH = 4_000;
const MAX_TITLE_LENGTH = 1_000;
const WORK_ITEM_FIELDS = ['System.WorkItemType', 'System.Title', 'System.Description', 'Microsoft.VSTS.TCM.ReproSteps', 'Microsoft.VSTS.Common.AcceptanceCriteria'];
const PROJECT_FIELD = 'System.TeamProject';

const commit = z.object({ commitId: z.string() });
const pullRequestSchema = z.object({
  title: z.string(),
  description: z.string().nullish(),
  isDraft: z.boolean().nullish(),
  lastMergeTargetCommit: commit,
});
const iterationsSchema = z.object({ value: z.array(z.object({ id: z.number(), sourceRefCommit: commit, commonRefCommit: commit })).min(1) });
const changesSchema = z.object({
  changeEntries: z.array(
    z.object({
      changeTrackingId: z.number(),
      changeType: z.string(),
      originalPath: z.string().nullish(),
      item: z.object({ path: z.string().nullish(), isFolder: z.boolean().nullish() }).nullish(),
    }),
  ),
  nextSkip: z.number().nullish(),
  nextTop: z.number().nullish(),
});
const itemsSchema = z.object({ value: z.array(z.object({ path: z.string(), isFolder: z.boolean().nullish() })) });
const threadsSchema = z.object({
  value: z.array(
    z.object({
      id: z.number(),
      isDeleted: z.boolean().nullish(),
      properties: z.record(z.string(), z.object({ $value: z.unknown() })).nullish(),
      threadContext: z.object({ filePath: z.string().nullish() }).nullish(),
      comments: z.array(z.object({ id: z.number(), content: z.string().nullish(), isDeleted: z.boolean().nullish(), author: commentAuthorSchema.nullish() })).nullish(),
    }),
  ),
});

const workItemLinksSchema = z.object({ value: z.array(z.object({ id: z.coerce.number().int() })) });
const workItemsSchema = z.object({ value: z.array(z.object({ id: z.number(), fields: z.record(z.string(), z.unknown()) }).nullable()) });

export interface Change {
  readonly path: string;
  readonly originalPath: string;
  readonly isNew: boolean;
  readonly trackingId: number;
}
export interface OwnThread {
  readonly id: number;
  readonly key: string;
  readonly path: string | null;
  /** Null when someone deleted the comment. */
  readonly commentId: number | null;
  readonly content: string;
}
export type PullRequestClient = ReturnType<typeof createPullRequestClient>;

export function createPullRequestClient(environment: Environment, fetchFn: typeof fetch = fetch) {
  const { collectionUrl, projectName, projectId, repositoryId, pullRequestId, token } = environment;
  const project = `${collectionUrl.replace(/\/$/, '')}/${encodeURIComponent(projectId)}/_apis`;
  const repository = `${project}/git/repositories/${encodeURIComponent(repositoryId)}`;
  const pullRequest = `${repository}/pullRequests/${pullRequestId}`;

  const send = async (url: string, query: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> => {
    const parameters = new URLSearchParams({ ...query, 'api-version': API_VERSION });
    const response = await fetchFn(`${url}?${parameters}`, {
      ...init,
      headers: { accept: 'application/json', ...init.headers, authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.status === 403) throw new Error('The build account may not do this. Give it "Contribute to pull requests" on the repository.');
    if (!response.ok && response.status !== 404) throw new Error(`Azure DevOps answered ${response.status}`);
    return response;
  };
  const get = async <T>(url: string, schema: z.ZodType<T>, query?: Record<string, string>): Promise<T> => {
    const response = await send(url, query);
    if (!response.ok) throw new Error(`Azure DevOps answered ${response.status}`);
    return schema.parse(await response.json());
  };
  const write = async (url: string, method: 'POST' | 'PATCH', body: unknown): Promise<void> => {
    const response = await send(url, {}, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Azure DevOps answered ${response.status}`);
  };

  return {
    async getDetails() {
      const [details, iterations] = await Promise.all([get(pullRequest, pullRequestSchema), get(`${pullRequest}/iterations`, iterationsSchema)]);
      const latest = iterations.value.reduce((a, b) => (b.id > a.id ? b : a));
      return {
        title: details.title,
        description: details.description ?? '',
        isDraft: details.isDraft ?? false,
        targetCommit: details.lastMergeTargetCommit.commitId,
        iterationId: latest.id,
        sourceCommit: latest.sourceRefCommit.commitId,
        baseCommit: latest.commonRefCommit.commitId,
        iterations: iterations.value.map(({ id, sourceRefCommit }) => ({ id, sourceCommit: sourceRefCommit.commitId })),
      };
    },

    /** The work items that the pull request is linked to. Those of other projects stay out: the assistant can be off there, and everyone here sees the summary. */
    async getWorkItems(): Promise<ReviewContext['workItems']> {
      const { value: links } = await get(`${pullRequest}/workitems`, workItemLinksSchema);
      if (links.length === 0) return [];
      const ids = links.slice(0, MAX_WORK_ITEMS).map(({ id }) => id).join(',');
      const { value } = await get(`${project}/wit/workitems`, workItemsSchema, { ids, fields: [...WORK_ITEM_FIELDS, PROJECT_FIELD].join(','), errorPolicy: 'omit' });
      return value.flatMap((item) => {
        if (!item || String(item.fields[PROJECT_FIELD]).toLowerCase() !== projectName.toLowerCase()) return [];
        const [type, title, description, reproSteps, acceptanceCriteria] = WORK_ITEM_FIELDS.map((name) => fieldToText(item.fields[name], MAX_FIELD_LENGTH));
        return [{ id: item.id, type: type ?? '', title: (title ?? '').slice(0, MAX_TITLE_LENGTH), description: description || reproSteps || '', acceptanceCriteria: acceptanceCriteria ?? '' }];
      });
    },

    /** Files that exist after the change. Deleted files have nothing to comment on. With "since", only what changed after that iteration. */
    async getChanges(iterationId: number, since?: number): Promise<readonly Change[]> {
      const entries: z.infer<typeof changesSchema>['changeEntries'] = [];
      const compareTo: Record<string, string> = since === undefined ? {} : { $compareTo: String(since) };
      let page: Record<string, string> | null = compareTo;
      while (page) {
        const { changeEntries, nextSkip, nextTop }: z.infer<typeof changesSchema> = await get(`${pullRequest}/iterations/${iterationId}/changes`, changesSchema, page);
        entries.push(...changeEntries);
        page = nextTop ? { ...compareTo, $skip: String(nextSkip ?? 0), $top: String(nextTop) } : null;
      }
      return entries.flatMap(({ item, changeType, originalPath, changeTrackingId }) => {
        const kinds = changeType.toLowerCase().split(/,\s*/);
        if (!item?.path || item.isFolder || kinds.includes('delete')) return [];
        return [{ path: item.path, originalPath: originalPath ?? item.path, isNew: kinds.includes('add'), trackingId: changeTrackingId }];
      });
    },

    /** Undefined when the file does not exist. Null when it is binary or too large. */
    async getFile(path: string, commitId: string): Promise<string | null | undefined> {
      const query = { path, 'versionDescriptor.version': commitId, 'versionDescriptor.versionType': 'commit' };
      const response = await send(`${repository}/items`, query, { headers: { accept: 'application/octet-stream' } });
      if (!response.ok) return undefined;
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_FILE_BYTES) return null;
      const text = new TextDecoder().decode(bytes);
      return text.includes('\0') ? null : text;
    },

    /** All files below a folder. Empty when the folder does not exist. */
    async listFiles(folder: string, commitId: string): Promise<readonly string[]> {
      const query = { scopePath: folder, recursionLevel: 'Full', 'versionDescriptor.version': commitId, 'versionDescriptor.versionType': 'commit' };
      const response = await send(`${repository}/items`, query);
      if (!response.ok) return [];
      return itemsSchema.parse(await response.json()).value.filter(({ isFolder }) => !isFolder).map(({ path }) => path);
    },

    /** Threads this task made earlier, including resolved and deleted ones. */
    async getOwnThreads(): Promise<readonly OwnThread[]> {
      const { value } = await get(`${pullRequest}/threads`, threadsSchema);
      return value.flatMap(({ id, isDeleted, properties, threadContext, comments }) => {
        const key = properties?.[COMMENT_PROPERTY]?.$value;
        const first = comments?.[0];
        if (typeof key !== 'string' || !isBuildAccount(first?.author)) return [];
        return [{ id, key, path: threadContext?.filePath ?? null, commentId: isDeleted || first?.isDeleted ? null : (first?.id ?? null), content: first?.content ?? '' }];
      });
    },

    addComment(key: string, content: string, position: { change: Change; line: number; length: number; iterationId: number }) {
      const { change, line, length, iterationId } = position;
      return write(`${pullRequest}/threads`, 'POST', {
        comments: [{ parentCommentId: 0, content, commentType: TEXT_COMMENT }],
        status: ACTIVE,
        properties: { [COMMENT_PROPERTY]: key },
        threadContext: { filePath: change.path, rightFileStart: { line, offset: 1 }, rightFileEnd: { line, offset: length + 1 } },
        pullRequestThreadContext: { changeTrackingId: change.trackingId, iterationContext: { firstComparingIteration: iterationId, secondComparingIteration: iterationId } },
      });
    },
    addSummary: (key: string, content: string) =>
      // Closed, so that it never blocks a policy that requires resolved comments.
      write(`${pullRequest}/threads`, 'POST', { comments: [{ parentCommentId: 0, content, commentType: TEXT_COMMENT }], status: CLOSED, properties: { [COMMENT_PROPERTY]: key } }),
    updateComment: (threadId: number, commentId: number, content: string) =>
      write(`${pullRequest}/threads/${threadId}/comments/${commentId}`, 'PATCH', { content }),
  };
}
