import { COMMENT_PROPERTY, commentAuthorSchema, isBuildAccount, SUMMARY_KEY } from '@assist/shared';
import { z } from 'zod';
import { rootOf, type CallAzdo } from './azdoApi';
import { isReviewPipeline } from './reviewFile';

const listOf = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item) });
const definitionsSchema = listOf(z.object({ id: z.number(), name: z.string().default(''), path: z.string().optional(), process: z.object({ yamlFilename: z.string().optional() }).optional() }));
const buildSchema = z.object({ id: z.number(), status: z.string().nullish(), result: z.string().nullish() });
const repositorySchema = z.object({ id: z.guid(), name: z.string(), project: z.object({ id: z.guid(), name: z.string() }) });
const threadsSchema = listOf(
  z.object({
    isDeleted: z.boolean().nullish(),
    properties: z.record(z.string(), z.object({ $value: z.unknown() })).nullish(),
    comments: z.array(z.object({ content: z.string().nullish(), author: commentAuthorSchema.nullish() })).nullish(),
  }),
);

export interface PullRequestPage {
  readonly pullRequestId: number;
  /** An ID, or a name together with the project. */
  readonly repository: string;
  readonly project: string;
}
export interface ReviewRun {
  readonly url: string;
  readonly isRunning: boolean;
  readonly hasFailed: boolean;
  /** Some step had a problem, for example a linked repository that could not be read. */
  readonly hasWarnings: boolean;
}
export type ReviewPipeline = ReturnType<typeof createReviewPipeline>;

/** The folder of the pipelines that the setup makes. A team can also make one by hand. */
export const PIPELINE_FOLDER = '\\Foundry Assist';
export interface FoundPipeline {
  readonly id: number;
  readonly name: string;
  readonly isOwn: boolean;
}

/** The review pipelines of a repository, the ones from the setup first. */
export async function findPipelines(call: CallAzdo, projectId: string, repositoryId: string): Promise<readonly FoundPipeline[]> {
  const query = { repositoryId, repositoryType: 'TfsGit', includeAllProperties: 'true' };
  const { value } = await call(`${projectId}/_apis/build/definitions`, definitionsSchema, { query });
  return value
    .filter(({ process }) => isReviewPipeline(process?.yamlFilename))
    .map(({ id, name, path }) => ({ id, name, isOwn: path?.toLowerCase() === PIPELINE_FOLDER.toLowerCase() }))
    .sort((a, b) => Number(b.isOwn) - Number(a.isOwn) || a.id - b.id);
}

/** Starts reviews of one pull request and shows how they went. */
export function createReviewPipeline(call: CallAzdo, organization: string, { pullRequestId, repository, project }: PullRequestPage) {
  const branch = `refs/pull/${pullRequestId}/merge`;
  const toRun = (projectName: string, { id, status, result }: z.infer<typeof buildSchema>): ReviewRun => ({
    url: `${rootOf(organization)}/${encodeURIComponent(projectName)}/_build/results?buildId=${id}`,
    isRunning: status !== 'completed',
    hasFailed: status === 'completed' && result !== 'succeeded' && result !== 'partiallySucceeded',
    hasWarnings: result === 'partiallySucceeded',
  });
  const loadPipeline = async () => {
    const found = await call(`${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repository)}`, repositorySchema);
    const [pipeline] = await findPipelines(call, found.project.id, found.id);
    return { repository: found, pipelineId: pipeline?.id };
  };
  let loaded: ReturnType<typeof loadPipeline> | null = null;
  const getPipeline = () => (loaded ??= loadPipeline().catch((error: unknown) => {
    loaded = null; // so that the next call tries again
    throw error;
  }));

  return {
    getIds: async () => {
      const { repository: { id: repositoryId, project: { id: projectId } } } = await getPipeline();
      return { projectId, repositoryId };
    },
    isSetUp: async (): Promise<boolean> => (await getPipeline()).pipelineId !== undefined,
    /** The pipeline runs on the merged code, which Azure DevOps keeps in its own branch for each pull request. */
    async start(): Promise<ReviewRun> {
      const { repository: { id: repositoryId, project: { id, name } }, pipelineId } = await getPipeline();
      if (pipelineId === undefined) throw new Error('Reviews are not set up for this repository. A project administrator can do that under Project settings > Foundry Assist.');
      const { forkSource } = await call(`${id}/_apis/git/repositories/${repositoryId}/pullRequests/${pullRequestId}`, z.object({ forkSource: z.unknown().optional() }));
      if (forkSource) throw new Error('This pull request comes from a fork. Its author could change what the pipeline does, so it cannot be started here.');
      return toRun(name, await call(`${id}/_apis/build/builds`, buildSchema, { method: 'POST', body: { definition: { id: pipelineId }, sourceBranch: branch } }));
    },
    async getLastRun(): Promise<ReviewRun | null> {
      const { repository: { project: { id, name } }, pipelineId } = await getPipeline();
      if (pipelineId === undefined) return null;
      const query = { definitions: String(pipelineId), branchName: branch, $top: '1', queryOrder: 'queueTimeDescending' };
      const [build] = (await call(`${id}/_apis/build/builds`, listOf(buildSchema), { query })).value;
      return build ? toRun(name, build) : null;
    },
    /** The text of the summary that the review placed in the pull request. */
    async getSummary(): Promise<string | null> {
      const { repository: { id, project: { id: projectId } } } = await getPipeline();
      const { value } = await call(`${projectId}/_apis/git/repositories/${id}/pullRequests/${pullRequestId}/threads`, threadsSchema);
      const thread = value.find(({ isDeleted, properties, comments }) => !isDeleted && isBuildAccount(comments?.[0]?.author) && properties?.[COMMENT_PROPERTY]?.$value === SUMMARY_KEY);
      return thread?.comments?.[0]?.content ?? null;
    },
  };
}
