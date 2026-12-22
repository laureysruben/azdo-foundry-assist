import { z } from 'zod';

const DEFAULT_DAILY_SUMMARY_LIMIT = 50;

const settingsSchema = z.object({
  AZDO_ORGANIZATION: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/, 'must be the organization name only'),
  FOUNDRY_ENDPOINT: z.string().regex(/^https:\/\/[^/]+\/openai\/v1\/$/, 'must look like https://<resource>.openai.azure.com/openai/v1/'),
  FOUNDRY_DEPLOYMENT: z.string().min(1),
  AZURE_CLIENT_ID: z.string().min(1).optional(),
  AzureWebJobsStorage__accountName: z.string().regex(/^[a-z0-9]{3,24}$/, 'must be a storage account name'),
  DAILY_SUMMARY_LIMIT: z.coerce.number().int().min(1).default(DEFAULT_DAILY_SUMMARY_LIMIT),
});

export interface Config {
  readonly organization: string;
  readonly foundryEndpoint: string;
  readonly foundryDeployment: string;
  readonly managedIdentityClientId: string | undefined;
  readonly storageAccountName: string;
  readonly dailySummaryLimit: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = settingsSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid app settings. ${problems.join('; ')}`);
  }
  return {
    organization: parsed.data.AZDO_ORGANIZATION,
    foundryEndpoint: parsed.data.FOUNDRY_ENDPOINT,
    foundryDeployment: parsed.data.FOUNDRY_DEPLOYMENT,
    managedIdentityClientId: parsed.data.AZURE_CLIENT_ID,
    storageAccountName: parsed.data.AzureWebJobsStorage__accountName,
    dailySummaryLimit: parsed.data.DAILY_SUMMARY_LIMIT,
  };
}
