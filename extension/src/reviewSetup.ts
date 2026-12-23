import type { AutoReview, LinkedRepository } from '@assist/shared';
import { z } from 'zod';
import { AzdoError, rootOf, type CallAzdo } from './azdoApi';
import { isSameFile, REVIEW_FILE } from './reviewFile';
import { findPipelines, PIPELINE_FOLDER, type FoundPipeline } from './reviewPipeline';

const SETUP_BRANCH = 'refs/heads/foundry-assist/setup';
const BUILD_POLICY = '0609b952-1397-4640-95ec-e00a01b2c241';
const PARALLEL = 4;

const listOf = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item) });
const idSchema = z.object({ id: z.number() });
const repositorySchema = z.object({ id: z.guid(), name: z.string(), defaultBranch: z.string().optional(), isDisabled: z.boolean().optional() });
const policySchema = z.looseObject({
  id: z.number(),
  isEnabled: z.boolean(),
  settings: z.looseObject({
    buildDefinitionId: z.number().optional(), manualQueueOnly: z.boolean().optional(),
    scope: z.array(z.looseObject({ repositoryId: z.string().nullish(), refName: z.string().nullish() })).default([]),
  }),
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
  readonly pipelines: readonly FoundPipeline[];
  /** Every policy that starts one of these pipelines, also on other branches. */
  readonly policies: readonly Policy[];
}
export type SetupStatus = 'empty' | 'off' | 'new' | 'waiting' | 'outdated' | 'unfinished' | 'mismatch' | 'ready';

export function getStatus(repository: RepositorySetup, mode: AutoReview, wantedFile: string): SetupStatus {
  const { defaultBranch, file, setupUrl, pipelines } = repository;
  if (!defaultBranch) return 'empty';
  // First, because it means that reviews start at other moments than the page says.
  if (!followsMode(repository, mode)) return 'mismatch';
  if (mode === 'off') return 'off';
  if (setupUrl) return 'waiting';
  if (file === null) return 'new';
  if (!isSameFile(file, wantedFile)) return 'outdated';
  return pipelines.length > 0 && findMainPolicy(repository)?.isEnabled ? 'ready' : 'unfinished';
}

const isManual = ({ settings }: Policy) => Boolean(settings.manualQueueOnly);
const followsMode = ({ policies }: RepositorySetup, mode: AutoReview) =>
  policies.filter(({ isEnabled }) => isEnabled).every((policy) => mode !== 'off' && isManual(policy) === (mode === 'request'));
const findMainPolicy = ({ id, defaultBranch, policies }: RepositorySetup) => {
  const onMain = policies.filter(({ settings }) => settings.scope.some((scope) => scope.refName === defaultBranch && (!scope.repositoryId || scope.repositoryId.toLowerCase() === id.toLowerCase())));
  return onMain.find(({ isEnabled }) => isEnabled) ?? onMain[0];
};

export type ReviewSetup = ReturnType<typeof createReviewSetup>;

/** Sets up the review pipelines of one project, with the administrator's own permissions. */
export function createReviewSetup(call: CallAzdo, organization: string, project: { readonly id: string; readonly name: string }) {
  const api = `${project.id}/_apis`;
  const urlOf = (repository: string, pullRequestId: number) =>
    `${rootOf(organization)}/${encodeURIComponent(project.name)}/_git/${encodeURIComponent(repository)}/pullrequest/${pullRequestId}`;
  const getFile = async (repositoryId: string, branch?: string): Promise<string | null> => {
    try {
      const query = { path: REVIEW_FILE, includeContent: 'true', $format: 'json', ...(branch ? { 'versionDescriptor.versionType': 'branch', 'versionDescriptor.version': branch.replace('refs/heads/', '') } : {}) };
      return (await call(`${api}/git/repositories/${repositoryId}/items`, z.object({ content: z.string().default('') }), { query })).content;
    } catch (error) {
      if (error instanceof AzdoError && error.status === 404) return null;
      throw error;
    }
  };

  return {
    /** Where an administrator gives the build account its permission. */
    permissionsUrl: `${rootOf(organization)}/${encodeURIComponent(project.name)}/_settings/repositories?_a=permissions`,

    /** Every repository in the organization that this person can read, the ones in this project first. */
    async loadLinkable(): Promise<readonly LinkedRepository[]> {
      const { value } = await call('_apis/git/repositories', listOf(repositorySchema.extend({ project: z.object({ id: z.guid(), name: z.string() }) })));
      const isHere = (projectId: string) => projectId.toLowerCase() === project.id.toLowerCase();
      return value
        .flatMap(({ id, name, defaultBranch, isDisabled, project: owner }) =>
          isDisabled || !defaultBranch ? [] : [{ id: id.toLowerCase(), projectId: owner.id.toLowerCase(), name: isHere(owner.id) ? name : `${owner.name}/${name}`, branch: defaultBranch }])
        .sort((a, b) => Number(isHere(b.projectId)) - Number(isHere(a.projectId)) || a.name.localeCompare(b.name));
    },

    async load(): Promise<readonly RepositorySetup[]> {
      const [repositories, policies, pullRequests] = await Promise.all([
        call(`${api}/git/repositories`, listOf(repositorySchema)),
        call(`${api}/policy/configurations`, listOf(policySchema), { query: { policyType: BUILD_POLICY, $top: '1000' } }),
        call(`${api}/git/pullrequests`, listOf(pullRequestSchema), { query: { 'searchCriteria.sourceRefName': SETUP_BRANCH, 'searchCriteria.status': 'active' } }),
      ]);
      const usable = repositories.value.filter(({ isDisabled }) => !isDisabled).sort((a, b) => a.name.localeCompare(b.name));
      return mapInBatches(usable, async ({ id, name, defaultBranch }) => {
        const [file, pipelines] = await Promise.all([defaultBranch ? getFile(id) : null, findPipelines(call, project.id, id)]);
        const setup = pullRequests.value.find(({ repository }) => repository.id === id);
        return {
          id, name, defaultBranch, file, pipelines,
          setupUrl: setup ? urlOf(name, setup.pullRequestId) : null,
          policies: policies.value.filter(({ settings }) => pipelines.some((pipeline) => pipeline.id === settings.buildDefinitionId)),
        };
      });
    },

    /** Opens a pull request, so that the main branch never changes without a review. Returns its address. */
    async proposeFile({ id, name, defaultBranch, file }: RepositorySetup, content: string): Promise<string> {
      if (!defaultBranch) throw new Error('This repository is empty.');
      await pushFile(id, defaultBranch, file === null ? 'add' : 'edit', content).catch((error: unknown) => {
        if (error instanceof AzdoError && error.status === 409) throw new Error('The branch foundry-assist/setup is left from an earlier setup. Delete it, then try again.');
        throw error;
      });
      const description = 'Adds the pipeline that reviews pull requests with AI. After the merge, finish the setup under Project settings > Foundry Assist.';
      const body = { sourceRefName: SETUP_BRANCH, targetRefName: defaultBranch, title: 'Review pull requests with AI', description };
      return urlOf(name, (await call(`${api}/git/repositories/${id}/pullrequests`, z.object({ pullRequestId: z.number() }), { method: 'POST', body })).pullRequestId);
    },

    /** Brings an open setup pull request up to date with the choices of now. False when it already was. */
    async updateProposal({ id }: RepositorySetup, content: string): Promise<boolean> {
      const proposed = await getFile(id, SETUP_BRANCH);
      if (proposed !== null && isSameFile(proposed, content)) return false;
      await pushFile(id, SETUP_BRANCH, proposed === null ? 'add' : 'edit', content);
      return true;
    },

    /** Switches the policies on again after "Off", also those on other branches. */
    async restore({ policies }: RepositorySetup, mode: AutoReview): Promise<readonly Policy[]> {
      const restored = policies.map((policy) => ({ ...withMode(policy, mode), isEnabled: true }));
      for (const policy of restored) await updatePolicy(policy);
      return restored;
    },

    /** Makes the existing policies start at the chosen moment. "Off" switches them off, so that nothing is lost. */
    async applyMode({ policies }: RepositorySetup, mode: AutoReview): Promise<void> {
      for (const policy of policies.filter(({ isEnabled }) => isEnabled)) {
        await updatePolicy(mode === 'off' ? { ...policy, isEnabled: false } : withMode(policy, mode));
      }
    },

    /** Creates what is missing: the pipeline, and the policy on the default branch that starts it. */
    async finish(repository: RepositorySetup, mode: AutoReview): Promise<void> {
      const { id, name, defaultBranch, pipelines } = repository;
      const existing = findMainPolicy(repository);
      if (existing) return updatePolicy({ ...withMode(existing, mode), isEnabled: true });
      const settings = {
        buildDefinitionId: pipelines[0]?.id ?? (await createPipeline(id, name)),
        manualQueueOnly: mode === 'request',
        displayName: 'AI review',
        queueOnSourceUpdateOnly: true, validDuration: 0, // a new push starts it, a change in the target branch does not
        scope: [{ repositoryId: id, refName: defaultBranch, matchKind: 'exact' }],
      };
      await call(`${api}/policy/configurations`, z.unknown(), { method: 'POST', body: { isEnabled: true, isBlocking: false, type: { id: BUILD_POLICY }, settings } });
    },

    /** Deletes the pipelines that the setup made, with their runs and policies. Leaves the file and everything made by hand. */
    async remove({ pipelines, policies }: RepositorySetup): Promise<void> {
      const own = pipelines.filter(({ isOwn }) => isOwn).map(({ id }) => id);
      for (const { id, settings } of policies) {
        if (own.some((pipelineId) => pipelineId === settings.buildDefinitionId)) await call(`${api}/policy/configurations/${id}`, z.unknown(), { method: 'DELETE' });
      }
      for (const id of own) await call(`${api}/build/definitions/${id}`, z.unknown(), { method: 'DELETE' });
    },
  };

  /** Adds a commit to the setup branch, on top of the given branch. */
  async function pushFile(repositoryId: string, base: string, changeType: 'add' | 'edit', content: string): Promise<void> {
    const { value } = await call(`${api}/git/repositories/${repositoryId}/refs`, listOf(z.object({ name: z.string(), objectId: z.string() })), { query: { filter: base.replace(/^refs\//, '') } });
    const tip = value.find(({ name }) => name === base);
    if (!tip) throw new Error(`The branch ${base.replace('refs/heads/', '')} could not be found.`);
    const change = { changeType, item: { path: REVIEW_FILE }, newContent: { content, contentType: 'rawtext' } };
    const push = { refUpdates: [{ name: SETUP_BRANCH, oldObjectId: tip.objectId }], commits: [{ comment: 'Review pull requests with AI', changes: [change] }] };
    await call(`${api}/git/repositories/${repositoryId}/pushes`, z.unknown(), { method: 'POST', body: push });
  }
  async function createPipeline(repositoryId: string, name: string): Promise<number> {
    const configuration = { type: 'yaml', path: REVIEW_FILE, repository: { id: repositoryId, type: 'azureReposGit' } };
    return (await call(`${api}/pipelines`, idSchema, { method: 'POST', body: { name: `AI review - ${name}`, folder: PIPELINE_FOLDER, configuration } })).id;
  }
  /** Keeps what the team changed itself, such as a path filter. */
  async function updatePolicy(policy: Policy): Promise<void> {
    await call(`${api}/policy/configurations/${policy.id}`, z.unknown(), { method: 'PUT', body: policy });
  }
}

const withMode = (policy: Policy, mode: AutoReview): Policy => ({ ...policy, settings: { ...policy.settings, manualQueueOnly: mode === 'request' } });

async function mapInBatches<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<readonly R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += PARALLEL) results.push(...(await Promise.all(items.slice(start, start + PARALLEL).map(run))));
  return results;
}
