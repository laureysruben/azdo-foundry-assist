import { createReviewClient } from './backend';
import { readEnvironment } from './environment';
import { toWarning } from './logging';
import { createPullRequestClient } from './pullRequest';
import { findRepositories } from './repositories';
import { reviewPullRequest } from './review';

declare const BACKEND_URL: string; // filled in by extension/build.mjs

async function run(): Promise<void> {
  const environment = readEnvironment(process.env);
  if (!environment) return console.log('This run is not for a pull request in Azure Repos, so there is nothing to review.');
  await reviewPullRequest({
    client: createPullRequestClient(environment),
    ask: createReviewClient(BACKEND_URL, environment),
    findRepositories: (isExcluded) => findRepositories(environment, isExcluded),
    isRequested: environment.isRequested,
    log: (message) => console.log(message),
  });
}

// Advisory: a problem with the review is a warning and never blocks the merge.
run().catch((error: unknown) => console.log(toWarning(error)));
