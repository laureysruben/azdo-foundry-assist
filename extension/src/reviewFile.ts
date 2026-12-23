import { linkedFolder, type LinkedRepository } from '@assist/shared';

const FILE_NAME = 'foundry-review.yml';
export const REVIEW_FILE = `/${FILE_NAME}`;

export const isReviewPipeline = (yamlFilename: string | undefined): boolean => yamlFilename?.replace(/^\//, '').toLowerCase() === FILE_NAME;

/** The pipeline of one repository. All logic is in the task, so this file rarely changes. */
export function createReviewFile(pool: string | null, repositories: readonly LinkedRepository[] = []): string {
  const linked = [...repositories].sort((a, b) => (a.id < b.id ? -1 : 1)); // choosing them in another order is no change
  // JSON text is also valid YAML text, whatever the name of the pool is.
  return `# Reviews pull requests with AI. Made by Foundry Assist: change it under Project settings > Foundry Assist.
trigger: none
${linked.length === 0 ? '' : `resources:\n  repositories:\n${linked.map(toResource).join('')}`}pool:
  ${pool === null ? 'vmImage: ubuntu-latest' : `name: ${JSON.stringify(pool)}`}
${linked.length === 0 ? '' : CLEAN}steps:
  - checkout: self
    fetchDepth: 1
${linked.map(toCheckout).join('')}  - task: FoundryReview@0
`;
}

// So that old code is never used when a checkout fails on an agent of your own.
const CLEAN = `workspace:
  clean: resources
`;
const toResource = ({ name, branch }: LinkedRepository, index: number) => `    - repository: linked${index + 1}
      type: git
      name: ${JSON.stringify(name)}
      ref: ${JSON.stringify(branch)}
`;
// A repository that cannot be read must not stop the review.
const toCheckout = ({ id }: LinkedRepository, index: number) => `  - checkout: linked${index + 1}
    fetchDepth: 1
    path: s/${linkedFolder(id)}
    continueOnError: true
`;

export const isSameFile = (a: string, b: string): boolean => normalize(a) === normalize(b);
const normalize = (text: string) => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').trim();
