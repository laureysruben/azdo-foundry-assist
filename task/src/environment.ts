import { z } from 'zod';

const variablesSchema = z.object({
  SYSTEM_COLLECTIONURI: z.url({ protocol: /^https$/ }),
  SYSTEM_TEAMPROJECTID: z.string().min(1),
  BUILD_REPOSITORY_ID: z.string().min(1),
  SYSTEM_PULLREQUEST_PULLREQUESTID: z.coerce.number().int().positive(),
});
const connectionSchema = z.object({ parameters: z.object({ AccessToken: z.string().min(1) }) });

export interface Environment {
  readonly collectionUrl: string;
  readonly projectId: string;
  readonly repositoryId: string;
  readonly pullRequestId: number;
  readonly token: string;
}

/** Returns null outside pull request builds of Azure Repos. */
export function readEnvironment(env: NodeJS.ProcessEnv): Environment | null {
  if (!env.SYSTEM_PULLREQUEST_PULLREQUESTID || env.BUILD_REPOSITORY_PROVIDER !== 'TfsGit') return null;
  const variables = variablesSchema.parse(env);
  return {
    collectionUrl: variables.SYSTEM_COLLECTIONURI,
    projectId: variables.SYSTEM_TEAMPROJECTID,
    repositoryId: variables.BUILD_REPOSITORY_ID,
    pullRequestId: variables.SYSTEM_PULLREQUEST_PULLREQUESTID,
    // The agent gives every task the job's own token this way, so the pipeline does not have to pass it on.
    token: connectionSchema.parse(JSON.parse(env.ENDPOINT_AUTH_SYSTEMVSSCONNECTION ?? '{}')).parameters.AccessToken,
  };
}
