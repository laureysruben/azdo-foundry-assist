import { AzureCliCredential } from '@azure/identity';
import { countOutcomes } from './outcomes';

const AZURE_DEVOPS_SCOPE = '499b84ac-1321-427f-aa17-267ca6975798/.default'; // Azure DevOps itself, the same for everyone

async function run(): Promise<void> {
  const names = process.argv.slice(2);
  if (names.length !== 3) throw new Error('Usage: npm run review-stats -w eval -- <organization> <project> <repository>');
  const [organization = '', project = '', repository = ''] = names.map(encodeURIComponent);
  const { token } = await new AzureCliCredential().getToken(AZURE_DEVOPS_SCOPE);
  const { pullRequests, useful, notUseful, closed, open } = await countOutcomes(`https://dev.azure.com/${organization}/${project}/_apis/git/repositories/${repository}`, token);
  console.log(`Review comments in the last ${pullRequests} completed pull requests:`);
  console.table({ 'Useful (fixed)': useful, "Not useful (won't fix, by design)": notUseful, 'Closed without a reason': closed, 'Never resolved': open });
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
