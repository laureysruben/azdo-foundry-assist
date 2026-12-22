import { createExclusions, parseRules, RULES_PATH, type IsExcluded } from '@assist/shared/files';
import { readFile, type Read } from './azdoReader';

const MAX_RULES_LENGTH = 300_000;

/** The exclusions that a repository sets itself. Throws when they cannot be read, so that nothing slips through. */
export function createExclusionReader(read: Read, projectId: string): (repositoryId: string) => Promise<IsExcluded> {
  const loaded = new Map<string, Promise<IsExcluded>>();
  const load = async (repositoryId: string) => {
    const rules = await readFile(read, projectId, repositoryId, RULES_PATH, MAX_RULES_LENGTH).catch((error: unknown) => {
      if ((error as { status?: unknown }).status === 404) return undefined;
      throw error;
    });
    return createExclusions(parseRules(rules));
  };
  return (repositoryId) => {
    const exclusions = loaded.get(repositoryId) ?? load(repositoryId);
    loaded.set(repositoryId, exclusions);
    return exclusions;
  };
}
