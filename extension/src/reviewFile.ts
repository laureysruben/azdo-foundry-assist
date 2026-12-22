const FILE_NAME = 'foundry-review.yml';
export const REVIEW_FILE = `/${FILE_NAME}`;

export const isReviewPipeline = (yamlFilename: string | undefined): boolean => yamlFilename?.replace(/^\//, '').toLowerCase() === FILE_NAME;

/** The pipeline of one repository. All logic is in the task, so this file rarely changes. */
export function createReviewFile(pool: string | null): string {
  // JSON text is also valid YAML text, whatever the name of the pool is.
  return `# Reviews pull requests with AI. Made by Foundry Assist: change it under Project settings > Foundry Assist.
trigger: none
pool:
  ${pool === null ? 'vmImage: ubuntu-latest' : `name: ${JSON.stringify(pool)}`}
steps:
  - checkout: self
    fetchDepth: 1
  - task: FoundryReview@0
`;
}

export const isSameFile = (a: string, b: string): boolean => normalize(a) === normalize(b);
const normalize = (text: string) => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').trim();
