import { app, type HttpResponseInit } from '@azure/functions';
import { AzureCliCredential, getBearerTokenProvider, ManagedIdentityCredential } from '@azure/identity';
import OpenAI from 'openai';
import { loadConfig } from './config';
import { createTextStreamer } from './foundry';
import { verifyCaller } from './identity';
import { createSummarizeHandler } from './summarize';

const FOUNDRY_SCOPE = 'https://ai.azure.com/.default';

const config = loadConfig(process.env);
// Managed identity in Azure; the developer's own `az login` when running locally.
const credential = config.managedIdentityClientId
  ? new ManagedIdentityCredential({ clientId: config.managedIdentityClientId })
  : new AzureCliCredential();
const client = new OpenAI({
  baseURL: config.foundryEndpoint,
  apiKey: getBearerTokenProvider(credential, FOUNDRY_SCOPE),
});
const streamText = createTextStreamer({ client, deployment: config.foundryDeployment });

app.setup({ enableHttpStream: true });

app.http('summarize', {
  methods: ['POST'],
  // Callers are checked in the handler with their Azure DevOps identity.
  authLevel: 'anonymous',
  handler: (request, context): Promise<HttpResponseInit> =>
    createSummarizeHandler({
      verifyCaller: (token) => verifyCaller({ token, organization: config.organization }),
      streamText,
      log: (level, message, details) => context[level](message, JSON.stringify(details)),
    })(request),
});
