import { app, type InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';
import { AzureCliCredential, getBearerTokenProvider, ManagedIdentityCredential } from '@azure/identity';
import OpenAI from 'openai';
import { createStatusHandler, createUsageHandler } from './admin';
import { createAssistHandler } from './assist';
import { loadConfig } from './config';
import { createCounters } from './counters';
import { createDailyLimit } from './dailyLimit';
import { createModel } from './foundry';
import type { Log } from './http';
import { verifyCaller } from './identity';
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

const modelFor = (deployment: string) => createModel({ client, deployment });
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
app.http('assist', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) =>
    createAssistHandler({
      ...common,
      modelFor: (feature) => modelFor(config.deploymentFor(feature)),
      recordUsage: (feature, usage) => usageLog.record(feature, config.deploymentFor(feature), usage),
      log: logTo(context),
    })(request),
});

app.http('status', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) =>
    createStatusHandler({
      ...common,
      organization: config.organization,
      deploymentFor: config.deploymentFor,
      modelFor,
      recordUsage: usageLog.record,
      log: logTo(context),
    })(request),
});

app.http('usage', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) => createUsageHandler({ ...common, usageLog, log: logTo(context) })(request),
});
