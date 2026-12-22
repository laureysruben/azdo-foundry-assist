import { createReviewClient } from './backend';
import { readEnvironment } from './environment';
import { toWarning } from './logging';
import { createPullRequestClient } from './pullRequest';
import { reviewPullRequest } from './review';

declare const BACKEND_URL: string; // filled in by extension/build.mjs

async function run(): Promise<void> {
  const environment = readEnvironment(process.env);
  if (!environment) return console.log('This is not a pull request build of Azure Repos, so there is nothing to review.');
  await reviewPullRequest({
    client: createPullRequestClient(environment),
    askForReview: createReviewClient(BACKEND_URL, environment.token),
    log: (message) => console.log(message),
  });
}

// Advisory: a problem with the review is a warning and never blocks the merge.
run().catch((error: unknown) => console.log(toWarning(error)));
