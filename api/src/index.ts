import { app, type InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';
import { AzureCliCredential, getBearerTokenProvider, ManagedIdentityCredential } from '@azure/identity';
import type { Feature, Usage } from '@assist/shared';
import OpenAI from 'openai';
import { createStatusHandler, createUsageHandler } from './admin';
import { createAssistHandler } from './assist';
import { loadConfig } from './config';
import { createCounters } from './counters';
import { createDailyLimit } from './dailyLimit';
import { createFeedbackHandler, reportOutcomes } from './feedback';
import { createModel } from './foundry';
import type { Log } from './http';
import { verifyCaller } from './identity';
import { createReviewHandler } from './review';
import { createUsageLog } from './usage';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';
const LIMIT_TABLE = 'assistusage';
const USAGE_TABLE = 'assistmetrics';
const OUTCOME_TABLE = 'assistoutcomes';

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

const outcomes = tableFor(OUTCOME_TABLE);
const modelFor = (deployment: string) => createModel({ client, deployment });
const limits = tableFor(LIMIT_TABLE);
const common = {
  verifyCaller: (token: string) => verifyCaller({ token, organization: config.organization }),
  useDailyLimit: createDailyLimit({ counters: limits, limit: config.dailySummaryLimit }),
};
const useReviewLimit = createDailyLimit({ counters: limits, limit: config.dailyReviewLimit, prefix: 'review-' });
const logTo =
  (context: InvocationContext): Log =>
  (level, message, details) =>
    context[level](message, JSON.stringify(details));

app.setup({ enableHttpStream: true });

// Every handler checks the caller's Azure DevOps identity itself, hence authLevel 'anonymous'.
const modelDependencies = (context: InvocationContext) => ({
  ...common,
  modelFor: (feature: Feature) => modelFor(config.deploymentFor(feature)),
  recordUsage: (feature: Feature, usage: Usage | null) => usageLog.record(feature, config.deploymentFor(feature), usage),
  log: logTo(context),
});

app.http('assist', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createAssistHandler(modelDependencies(context))(request),
});

// Pipelines share one identity per project, so reviews have their own limit.
app.http('review', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createReviewHandler({ ...modelDependencies(context), useDailyLimit: useReviewLimit })(request),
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
  handler: (request, context) => createUsageHandler({ ...common, usageLog, getOutcomes: () => reportOutcomes(outcomes), log: logTo(context) })(request),
});

app.http('feedback', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createFeedbackHandler({ ...common, counters: outcomes, log: logTo(context) })(request),
});
