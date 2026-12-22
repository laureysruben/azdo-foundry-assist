import { z } from 'zod';

const variablesSchema = z.object({
  SYSTEM_COLLECTIONURI: z.url({ protocol: /^https$/ }),
  SYSTEM_TEAMPROJECTID: z.string().min(1),
  SYSTEM_TEAMPROJECT: z.string().min(1),
  BUILD_REPOSITORY_ID: z.string().min(1),
  BUILD_REPOSITORY_NAME: z.string().default(''),
  BUILD_SOURCESDIRECTORY: z.string().default(''),
});
const connectionSchema = z.object({ parameters: z.object({ AccessToken: z.string().min(1) }) });

/** The branch of a run that someone started for one pull request. */
const PULL_REQUEST_BRANCH = /^refs\/pull\/([1-9]\d*)\/merge$/;

export interface Environment {
  readonly collectionUrl: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly repositoryId: string;
  readonly pullRequestId: number;
  readonly repositoryName: string;
  /** Where the agent checks out code. */
  readonly sourcesDirectory: string;
  /** Someone started this run, instead of a branch policy. */
  readonly isRequested: boolean;
  /** The newest commit of the pull request when this run started. Empty when it is not known. */
  readonly startCommit: string;
  readonly token: string;
}

/** Returns null for runs that are not for a pull request in Azure Repos. */
export function readEnvironment(env: NodeJS.ProcessEnv): Environment | null {
  const pullRequestId = Number(env.SYSTEM_PULLREQUEST_PULLREQUESTID || PULL_REQUEST_BRANCH.exec(env.BUILD_SOURCEBRANCH ?? '')?.[1]);
  if (!Number.isInteger(pullRequestId) || env.BUILD_REPOSITORY_PROVIDER !== 'TfsGit') return null;
  const variables = variablesSchema.parse(env);
  return {
    collectionUrl: variables.SYSTEM_COLLECTIONURI,
    projectId: variables.SYSTEM_TEAMPROJECTID,
    projectName: variables.SYSTEM_TEAMPROJECT,
    repositoryId: variables.BUILD_REPOSITORY_ID,
    pullRequestId,
    repositoryName: variables.BUILD_REPOSITORY_NAME,
    sourcesDirectory: variables.BUILD_SOURCESDIRECTORY,
    startCommit: env.SYSTEM_PULLREQUEST_SOURCECOMMITID ?? '',
    isRequested: env.BUILD_REASON === 'Manual',
    // The agent gives every task the job's own token this way, so the pipeline does not have to pass it on.
    token: connectionSchema.parse(JSON.parse(env.ENDPOINT_AUTH_SYSTEMVSSCONNECTION ?? '{}')).parameters.AccessToken,
  };
}
