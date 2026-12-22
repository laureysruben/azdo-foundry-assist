import type { ReviewContext } from '@assist/shared';
import type { IsExcluded } from '@assist/shared/files';
import type { PullRequestClient } from './pullRequest';
import { describeFolders, describeLinked, type Repository } from './repositories';

const CONVENTION_FILES = ['/AGENTS.md', '/CLAUDE.md', '/CONTRIBUTING.md', '/README.md'];
const MAX_CONVENTION_LENGTH = 6_000;

interface ContextOptions {
  readonly client: Pick<PullRequestClient, 'getFile' | 'getWorkItems'>;
  readonly repositories: readonly Repository[];
  readonly isExcluded: IsExcluded;
  readonly targetCommit: string;
  readonly log: (message: string) => void;
}

/** What the model gets besides the changed lines. */
export async function collectContext({ client, repositories, isExcluded, targetCommit, log }: ContextOptions): Promise<ReviewContext> {
  const [files, workItems, described] = await Promise.all([
    Promise.all(CONVENTION_FILES.filter((path) => !isExcluded(path)).map(async (path) => ({ path, text: await client.getFile(path, targetCommit) }))),
    client.getWorkItems().catch((error: unknown) => {
      log(`The linked work items could not be read, so they were left out. ${error instanceof Error ? error.message : ''}`);
      return [];
    }),
    Promise.all(repositories.map(async (repository, index) => ({ name: repository.name, folders: await (index === 0 ? describeFolders : describeLinked)(repository) }))),
  ]);
  const conventions = files.flatMap(({ path, text }) => (text ? [{ path, text: text.slice(0, MAX_CONVENTION_LENGTH) }] : []));
  return { repositories: described, conventions, workItems };
}
