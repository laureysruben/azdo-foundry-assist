import { app, type InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';
import { AzureCliCredential, getBearerTokenProvider, ManagedIdentityCredential } from '@azure/identity';
import OpenAI from 'openai';
import { createStatusHandler, createUsageHandler } from './admin';
import { loadConfig } from './config';
import { createCounters } from './counters';
import { createDailyLimit } from './dailyLimit';
import { createTextStreamer } from './foundry';
import type { Log } from './http';
import { verifyCaller } from './identity';
import { createSummarizeHandler } from './summarize';
import { createUsageLog } from './usage';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';
const LIMIT_TABLE = 'assistusage';
const USAGE_TABLE = 'assistmetrics';

const config = loadConfig(process.env);
// Managed identity in Azure; the developer's own `az login` when running locally.
const credential = config.managedIdentityClientId
  ? new ManagedIdentityCredential({ clientId: config.managedIdentityClientId })
  : new AzureCliCredential();
const client = new OpenAI({
  baseURL: config.foundryEndpoint,
  apiKey: getBearerTokenProvider(credential, FOUNDRY_SCOPE),
});
const tableFor = (name: string) =>
  createCounters(new TableClient(`https://${config.storageAccountName}.table.core.windows.net`, name, credential));
const usageLog = createUsageLog({ counters: tableFor(USAGE_TABLE), prices: config.modelPrices });

const streamTextFor = (deployment: string) => createTextStreamer({ client, deployment });
const common = {
  verifyCaller: (token: string) => verifyCaller({ token, organization: config.organization }),
  useDailyLimit: createDailyLimit({ counters: tableFor(LIMIT_TABLE), limit: config.dailySummaryLimit }),
};
const logTo =
  (context: InvocationContext): Log =>
  (level, message, details) =>
    context[level](message, JSON.stringify(details));

app.setup({ enableHttpStream: true });

// Every handler checks the caller's Azure DevOps identity itself, hence authLevel 'anonymous'.
app.http('summarize', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => {
    const deployment = config.deploymentFor('summary');
    return createSummarizeHandler({
      ...common,
      streamText: streamTextFor(deployment),
      recordUsage: (usage) => usageLog.record('summary', deployment, usage),
      log: logTo(context),
    })(request);
  },
});

app.http('status', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) =>
    createStatusHandler({
      ...common,
      organization: config.organization,
      deploymentFor: config.deploymentFor,
      streamTextFor,
      log: logTo(context),
    })(request),
});

app.http('usage', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) => createUsageHandler({ ...common, usageLog, log: logTo(context) })(request),
});
