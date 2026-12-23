import { z } from 'zod';
import type { PullRequestPage } from './reviewPipeline';

const id = z.coerce.number().int().positive().optional().catch(undefined);
const text = z.string().min(1).optional().catch(undefined);
const pullRequest = z.object({ pullRequestId: id, id, repositoryId: text, repository: z.object({ id: text }).optional().catch(undefined) });
/** Microsoft does not describe what it passes to tabs and menu items, so this accepts every form that is known to exist. */
const contextSchema = pullRequest.extend({ pullRequest: pullRequest.optional().catch(undefined) }).catch({});
const routeSchema = z.object({ parameters: id, pullRequestId: id, GitRepositoryName: text, project: text }).catch({});

/** Finds out which pull request is open, from what Azure DevOps passes along or else from the address of the page. */
export async function readPullRequestPage(contexts: readonly unknown[], getRoute: () => Promise<unknown>, projectId: string | undefined): Promise<PullRequestPage> {
  const parsed = contexts.map((context) => contextSchema.parse(context ?? {}));
  const candidates = parsed.flatMap((context) => (context.pullRequest ? [context.pullRequest, context] : [context]));
  const route = routeSchema.parse(await getRoute().catch(() => null));
  const pullRequestId = first(candidates, (item) => item.pullRequestId) ?? route.pullRequestId ?? route.parameters ?? first(candidates, (item) => item.id);
  const repository = first(candidates, (item) => item.repositoryId ?? item.repository?.id) ?? route.GitRepositoryName;
  const project = projectId ?? route.project;
  if (!pullRequestId || !repository || !project) throw new Error('Azure DevOps did not say which pull request this is.');
  return { pullRequestId, repository, project };
}

function first<T, R>(items: readonly T[], read: (item: T) => R | undefined): R | undefined {
  return items.map(read).find((value) => value !== undefined);
}
