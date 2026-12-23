import type { ReviewContext } from '@assist/shared';
import { collectConventions, type ConventionOptions } from './conventions';
import type { PullRequestClient } from './pullRequest';
import { describeFolders, describeLinked, type Repository } from './repositories';

interface ContextOptions extends ConventionOptions {
  readonly client: Pick<PullRequestClient, 'getFile' | 'listFiles' | 'getWorkItems'>;
  readonly repositories: readonly Repository[];
}

/** What the model gets besides the changed lines. */
export async function collectContext({ repositories, ...options }: ContextOptions): Promise<ReviewContext> {
  const { client, log } = options;
  const [conventions, workItems, described] = await Promise.all([
    collectConventions(options),
    client.getWorkItems().catch((error: unknown) => {
      log(`The linked work items could not be read, so they were left out. ${error instanceof Error ? error.message : ''}`);
      return [];
    }),
    Promise.all(repositories.map(async (repository, index) => ({ name: repository.name, folders: await (index === 0 ? describeFolders : describeLinked)(repository) }))),
  ]);
  return { repositories: described, conventions: [...conventions], workItems };
}
