import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AzureCliCredential, getBearerTokenProvider } from '@azure/identity';
import OpenAI from 'openai';
import { createModel } from '../../api/src/foundry';
import { caseSchema, runCase, type CaseResult, type EvaluationCase } from './cases';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';

// npm runs this in the eval folder.
function loadCases(): EvaluationCase[] {
  return ['examples', 'cases'].filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder).filter((file) => file.endsWith('.json')).sort().map((file) => {
      const parsed = caseSchema.safeParse(JSON.parse(readFileSync(join(folder, file), 'utf8')));
      if (!parsed.success) throw new Error(`${join(folder, file)} is not a valid case: ${parsed.error.message}`);
      return parsed.data;
    }),
  );
}

async function run(): Promise<void> {
  const { FOUNDRY_ENDPOINT: endpoint, FOUNDRY_DEPLOYMENT: deployment } = process.env;
  if (!endpoint || !deployment) throw new Error('Set FOUNDRY_ENDPOINT and FOUNDRY_DEPLOYMENT, and sign in with az login.');
  const client = new OpenAI({ baseURL: endpoint, apiKey: getBearerTokenProvider(new AzureCliCredential(), FOUNDRY_SCOPE) });
  const ask = createModel({ client, deployment });
  const verbose = process.argv.includes('--verbose');

  const results: CaseResult[] = [];
  for (const testCase of loadCases()) {
    const result = await runCase(testCase, ask);
    results.push(result);
    console.log(`${result.problems.length === 0 ? 'pass' : 'FAIL'}  ${result.name}  (${result.inputTokens} in, ${result.outputTokens} out)`);
    result.problems.forEach((problem) => console.log(`      ${problem}`));
    if (verbose) console.log(JSON.stringify(result.answer, null, 2));
  }
  const failed = results.filter(({ problems }) => problems.length > 0).length;
  const total = (name: 'inputTokens' | 'outputTokens') => results.reduce((sum, result) => sum + result[name], 0);
  console.log(`\n${results.length - failed} of ${results.length} passed. Tokens: ${total('inputTokens')} in, ${total('outputTokens')} out.`);
  if (failed > 0) process.exitCode = 1;
}

run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
