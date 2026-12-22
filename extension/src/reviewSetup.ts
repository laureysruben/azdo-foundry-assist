import type { AutoReview } from '@assist/shared';
import { z } from 'zod';
import { AzdoError, rootOf, type CallAzdo } from './azdoApi';
import { isSameFile, REVIEW_FILE } from './reviewFile';
import { findPipelines } from './reviewPipeline';

const SETUP_BRANCH = 'refs/heads/foundry-assist/setup';
const BUILD_POLICY = '0609b952-1397-4640-95ec-e00a01b2c241';
const PIPELINE_FOLDER = '\\Foundry Assist';
const PARALLEL = 4;

const listOf = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item) });
const idSchema = z.object({ id: z.number() });
const repositorySchema = z.object({ id: z.guid(), name: z.string(), defaultBranch: z.string().optional(), isDisabled: z.boolean().optional() });
const policySchema = z.looseObject({
  id: z.number(),
  isEnabled: z.boolean(),
  settings: z.looseObject({ buildDefinitionId: z.number().optional(), manualQueueOnly: z.boolean().optional() }),
});
const pullRequestSchema = z.object({ pullRequestId: z.number(), repository: z.object({ id: z.guid() }) });
type Policy = z.infer<typeof policySchema>;

export interface RepositorySetup {
  readonly id: string;
  readonly name: string;
  /** Missing in an empty repository. */
  readonly defaultBranch: string | undefined;
  /** The review file on the default branch. Null when there is none. */
  readonly file: string | null;
  readonly setupUrl: string | null;
  readonly pipelineIds: readonly number[];
  readonly policies: readonly Policy[];
}
export type SetupStatus = 'empty' | 'off' | 'new' | 'waiting' | 'outdated' | 'unfinished' | 'ready';

export function getStatus({ defaultBranch, file, setupUrl, pipelineIds, policies }: RepositorySetup, mode: AutoReview, wantedFile: string): SetupStatus {
  if (!defaultBranch) return 'empty';
  if (mode === 'off') return policies.length === 0 ? 'off' : 'unfinished';
  if (setupUrl) return 'waiting';
  if (file === null) return 'new';
  if (!isSameFile(file, wantedFile)) return 'outdated';
  const isPolicyRight = policies.some(({ isEnabled, settings }) => isEnabled && Boolean(settings.manualQueueOnly) === (mode === 'request'));
  return pipelineIds.length > 0 && isPolicyRight ? 'ready' : 'unfinished';
}

export type ReviewSetup = ReturnType<typeof createReviewSetup>;

/** Sets up the review pipelines of one project, with the administrator's own permissions. */
export function createReviewSetup(call: CallAzdo, organization: string, project: { readonly id: string; readonly name: string }) {
  const api = `${project.id}/_apis`;
  const urlOf = (repository: string, pullRequestId: number) =>
    `${rootOf(organization)}/${encodeURIComponent(project.name)}/_git/${encodeURIComponent(repository)}/pullrequest/${pullRequestId}`;
  const getFile = async (repositoryId: string): Promise<string | null> => {
    try {
      const query = { path: REVIEW_FILE, includeContent: 'true', $format: 'json' };
      return (await call(`${api}/git/repositories/${repositoryId}/items`, z.object({ content: z.string().default('') }), { query })).content;
    } catch (error) {
      if (error instanceof AzdoError && error.status === 404) return null;
      throw error;
    }
  };

  return {
    /** Where an administrator gives the build account its permission. */
    permissionsUrl: `${rootOf(organization)}/${encodeURIComponent(project.name)}/_settings/repositories?_a=permissions`,

    async load(): Promise<readonly RepositorySetup[]> {
      const [repositories, policies, pullRequests] = await Promise.all([
        call(`${api}/git/repositories`, listOf(repositorySchema)),
        call(`${api}/policy/configurations`, listOf(policySchema), { query: { policyType: BUILD_POLICY } }),
        call(`${api}/git/pullrequests`, listOf(pullRequestSchema), { query: { 'searchCriteria.sourceRefName': SETUP_BRANCH, 'searchCriteria.status': 'active' } }),
      ]);
      const usable = repositories.value.filter(({ isDisabled }) => !isDisabled).sort((a, b) => a.name.localeCompare(b.name));
      return mapInBatches(usable, async ({ id, name, defaultBranch }) => {
        const [file, pipelineIds] = await Promise.all([defaultBranch ? getFile(id) : null, findPipelines(call, project.id, id)]);
        const setup = pullRequests.value.find(({ repository }) => repository.id === id);
        return {
          id, name, defaultBranch, file, pipelineIds,
          setupUrl: setup ? urlOf(name, setup.pullRequestId) : null,
          policies: policies.value.filter(({ settings }) => settings.buildDefinitionId !== undefined && pipelineIds.includes(settings.buildDefinitionId)),
        };
      });
    },

    /** Opens a pull request, so that the main branch never changes without a review. Returns its address. */
    async proposeFile({ id, name, defaultBranch, file }: RepositorySetup, content: string): Promise<string> {
      if (!defaultBranch) throw new Error('This repository is empty.');
      const { value } = await call(`${api}/git/repositories/${id}/refs`, listOf(z.object({ name: z.string(), objectId: z.string() })), { query: { filter: defaultBranch.replace(/^refs\//, '') } });
      const base = value.find((ref) => ref.name === defaultBranch);
      if (!base) throw new Error('The default branch could not be found.');
      const change = { changeType: file === null ? 'add' : 'edit', item: { path: REVIEW_FILE }, newContent: { content, contentType: 'rawtext' } };
      const push = { refUpdates: [{ name: SETUP_BRANCH, oldObjectId: base.objectId }], commits: [{ comment: 'Review pull requests with AI', changes: [change] }] };
      await call(`${api}/git/repositories/${id}/pushes`, z.unknown(), { method: 'POST', body: push }).catch((error: unknown) => {
        if (error instanceof AzdoError && error.status === 409) throw new Error('The branch foundry-assist/setup is left from an earlier setup. Delete it, then try again.');
        throw error;
      });
      const description = 'Adds the pipeline that reviews pull requests with AI. After the merge, finish the setup under Project settings > Foundry Assist.';
      const body = { sourceRefName: SETUP_BRANCH, targetRefName: defaultBranch, title: 'Review pull requests with AI', description };
      return urlOf(name, (await call(`${api}/git/repositories/${id}/pullrequests`, z.object({ pullRequestId: z.number() }), { method: 'POST', body })).pullRequestId);
    },

    /** Creates or changes what is missing: the pipeline, and the policy that starts it. */
    async finish(repository: RepositorySetup, mode: AutoReview): Promise<void> {
      const { id, name, defaultBranch, pipelineIds, policies } = repository;
      if (mode === 'off') return deletePolicies(policies);
      const manualQueueOnly = mode === 'request';
      if (policies.length > 0) {
        for (const policy of policies) {
          // Keeps what the team changed itself, such as other branches or a path filter.
          await call(`${api}/policy/configurations/${policy.id}`, z.unknown(), { method: 'PUT', body: { ...policy, isEnabled: true, settings: { ...policy.settings, manualQueueOnly } } });
        }
        return;
      }
      const buildDefinitionId = pipelineIds[0] ?? (await createPipeline(id, name));
      const settings = {
        buildDefinitionId, manualQueueOnly, displayName: 'AI review',
        queueOnSourceUpdateOnly: true, validDuration: 0, // a new push starts it, a change in the target branch does not
        scope: [{ repositoryId: id, refName: defaultBranch, matchKind: 'exact' }],
      };
      await call(`${api}/policy/configurations`, z.unknown(), { method: 'POST', body: { isEnabled: true, isBlocking: false, type: { id: BUILD_POLICY }, settings } });
    },

    /** Deletes the policy and the pipeline with its runs. The file stays, because removing it needs a pull request. */
    async remove({ pipelineIds, policies }: RepositorySetup): Promise<void> {
      await deletePolicies(policies);
      for (const id of pipelineIds) await call(`${api}/build/definitions/${id}`, z.unknown(), { method: 'DELETE' });
    },
  };

  async function createPipeline(repositoryId: string, name: string): Promise<number> {
    const configuration = { type: 'yaml', path: REVIEW_FILE, repository: { id: repositoryId, type: 'azureReposGit' } };
    return (await call(`${api}/pipelines`, idSchema, { method: 'POST', body: { name: `AI review - ${name}`, folder: PIPELINE_FOLDER, configuration } })).id;
  }
  async function deletePolicies(policies: readonly Policy[]): Promise<void> {
    for (const { id } of policies) await call(`${api}/policy/configurations/${id}`, z.unknown(), { method: 'DELETE' });
  }
}

async function mapInBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<readonly R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += PARALLEL) results.push(...(await Promise.all(items.slice(start, start + PARALLEL).map(run))));
  return results;
}
