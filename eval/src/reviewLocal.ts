import { REVIEW_ANSWERS, type ReviewMode } from '@assist/shared';
import { AzureCliCredential, getBearerTokenProvider } from '@azure/identity';
import { basename, resolve } from 'node:path';
import OpenAI from 'openai';
import { createModel } from '../../api/src/foundry';
import { buildReviewPrompt } from '../../api/src/review';
import type { AskReview, ReviewReply } from '../../task/src/backend';
import { createGit } from '../../task/src/git';
import { openRepository } from '../../task/src/repositories';
import { reviewPullRequest } from '../../task/src/review';
import { createLocalPullRequest } from './localPullRequest';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';
const TIMEOUT_MS = 120_000;
const USAGE = 'Usage: npm run review-local -w eval -- <folder of the clone> <target branch or commit> <source branch or commit> [--diff-only] [--with=<folder of a linked clone>]...';
const WITH = '--with=';

/** Reviews two commits of a local clone with the same steps as the pipeline, and shows the result here. */
async function run(): Promise<void> {
  const isDiffOnly = process.argv.includes('--diff-only');
  const [folder, base, head] = process.argv.slice(2).filter((argument) => !argument.startsWith('--'));
  const linked = process.argv.filter((argument) => argument.startsWith(WITH)).map((argument) => resolve(process.env.INIT_CWD ?? '.', argument.slice(WITH.length)));
  const { FOUNDRY_ENDPOINT: endpoint, FOUNDRY_DEPLOYMENT: deployment } = process.env;
  if (!folder || !base || !head) throw new Error(USAGE);
  if (!endpoint || !deployment) throw new Error('Set FOUNDRY_ENDPOINT and FOUNDRY_DEPLOYMENT, and sign in with az login.');

  const directory = resolve(process.env.INIT_CWD ?? '.', folder); // the folder where npm was started
  const model = createModel({ client: new OpenAI({ baseURL: endpoint, apiKey: getBearerTokenProvider(new AzureCliCredential(), FOUNDRY_SCOPE) }), deployment });
  const ask: AskReview = async <M extends ReviewMode>(mode: M, { review, steps, findings }: Parameters<AskReview>[1]) => {
    const { text, truncated, usage } = await model(buildReviewPrompt({ mode, review, steps: [...steps], findings }), AbortSignal.timeout(TIMEOUT_MS));
    if (truncated) throw new Error('The answer was cut off.');
    return { result: REVIEW_ANSWERS[mode].parse(JSON.parse(text)), usage } as ReviewReply<M>;
  };
  const { client, posted } = await createLocalPullRequest(createGit(directory), base, head);
  const { sourceCommit } = await client.getDetails();
  await reviewPullRequest({
    client,
    ask,
    getPlan: async () => ({ mode: 'request', linked: [], instructions: '' }),
    findRepositories: async (isExcluded) => (isDiffOnly ? [] : Promise.all([openRepository(basename(directory), directory, isExcluded, sourceCommit), ...linked.map((other) => openRepository(basename(other), other, null))])),
    isRequested: true,
    log: console.log,
  });
  posted.forEach(({ place, text }) => console.log(`\n=== ${place}\n${text}`));
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
