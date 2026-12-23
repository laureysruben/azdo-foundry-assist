import { MAX_REVIEW_CALLS } from '@assist/shared';
import { app, type InvocationContext } from '@azure/functions';
import { TableClient } from '@azure/data-tables';
import { AzureCliCredential, getBearerTokenProvider, ManagedIdentityCredential } from '@azure/identity';
import OpenAI from 'openai';
import { createStatusHandler, createUsageHandler } from './admin';
import { createAssistHandler } from './assist';
import { createAzdoReader } from './azdoReader';
import { loadConfig } from './config';
import { createCounters } from './counters';
import { createDailyLimit, createReviewLimit } from './dailyLimit';
import { createDirectory } from './directory';
import { createFeedbackHandler, reportOutcomes } from './feedback';
import { createModel } from './foundry';
import type { Log } from './http';
import { verifyCaller } from './identity';
import { createPolicy } from './policy';
import { createProfileDraftHandler } from './profileDraft';
import { createReviewHandler } from './review';
import { createAccessHandler, createReviewPlanHandler, createSettingsHandler } from './settings';
import { createSettingsStore } from './settingsStore';
import { createUsageLog } from './usage';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';
const LIMIT_TABLE = 'assistusage';
const USAGE_TABLE = 'assistmetrics';
const PLACE_TABLE = 'assistplaces';
const OUTCOME_TABLE = 'assistoutcomes';
const SETTINGS_TABLE = 'assistsettings';

const config = loadConfig(process.env);
// Managed identity in Azure; the developer's own `az login` when running locally.
const credential = config.managedIdentityClientId
  ? new ManagedIdentityCredential({ clientId: config.managedIdentityClientId })
  : new AzureCliCredential();
const client = new OpenAI({
  baseURL: config.foundryEndpoint,
  apiKey: getBearerTokenProvider(credential, FOUNDRY_SCOPE),
});
const connectTo = (name: string) => new TableClient(`https://${config.storageAccountName}.table.core.windows.net`, name, credential);
const tableFor = (name: string) => createCounters(connectTo(name));
const usageLog = createUsageLog({ counters: tableFor(USAGE_TABLE), months: tableFor(LIMIT_TABLE), places: tableFor(PLACE_TABLE), prices: config.modelPrices });

const outcomes = tableFor(OUTCOME_TABLE);
const modelFor = (deployment: string) => createModel({ client, deployment });
const limits = tableFor(LIMIT_TABLE);
const store = createSettingsStore(connectTo(SETTINGS_TABLE));
const directory = createDirectory({ organization: config.organization });
const policy = createPolicy({ store, directory, config });
const common = {
  verifyCaller: (token: string) => verifyCaller({ token, organization: config.organization }),
  useDailyLimit: createDailyLimit({ counters: limits }),
};
const useReviewLimit = createReviewLimit(
  createDailyLimit({ counters: limits, prefix: 'review-' }),
  createDailyLimit({ counters: limits, prefix: 'reviewcall-' }),
  MAX_REVIEW_CALLS,
);
const logTo =
  (context: InvocationContext): Log =>
  (level, message, details) =>
    context[level](message, JSON.stringify(details));

app.setup({ enableHttpStream: true });

// Every handler checks the caller's Azure DevOps identity itself, hence authLevel 'anonymous'.
const modelDependencies = (context: InvocationContext) => ({
  ...common,
  authorize: policy.authorize,
  modelFor,
  recordUsage: usageLog.record,
  reserveTokens: usageLog.reserve,
  releaseTokens: usageLog.release,
  log: logTo(context),
});

const productDependencies = (context: InvocationContext) => ({
  ...modelDependencies(context),
  readAs: createAzdoReader(config.organization),
  organization: config.organization,
  getProjectSettings: async (projectId: string) => (await store.getProject(projectId)).settings,
});

app.http('assist', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createAssistHandler(productDependencies(context))(request),
});

app.http('profile-draft', {
  route: 'profile/draft',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createProfileDraftHandler({ ...productDependencies(context), isProjectAdmin: directory.isProjectAdmin })(request),
});

// Pipelines share one identity per project, so reviews have their own limit.
app.http('review', {
  route: 'review/step',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createReviewHandler({ ...modelDependencies(context), useDailyLimit: useReviewLimit })(request),
});

app.http('review-plan', {
  route: 'review/plan',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) => createReviewPlanHandler({ ...common, policy, log: logTo(context) })(request),
});

app.http('status', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) =>
    createStatusHandler({
      ...common,
      organization: config.organization,
      policy,
      modelFor,
      recordUsage: usageLog.record,
  getMonthTokens: usageLog.getMonthTokens,
      log: logTo(context),
    })(request),
});

app.http('usage', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) => createUsageHandler({ ...common, usageLog, policy, isOrganizationAdmin: directory.isOrganizationAdmin, getOutcomes: () => reportOutcomes(outcomes), log: logTo(context) })(request),
});

app.http('feedback', {
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: (request, context) => createFeedbackHandler({ ...common, counters: outcomes, log: logTo(context) })(request),
});

app.http('access', {
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: (request, context) => createAccessHandler({ ...common, policy, log: logTo(context) })(request),
});

app.http('settings', {
  methods: ['GET', 'PUT'],
  authLevel: 'anonymous',
  handler: (request, context) =>
    createSettingsHandler({ ...common, store, directory, config, log: logTo(context) })(request.method === 'PUT' ? 'PUT' : 'GET')(request),
});
