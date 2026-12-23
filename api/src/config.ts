import { FEATURES, type Feature } from '@assist/shared';
import { z } from 'zod';
import type { ModelPrices } from './usage';

const DEFAULT_DAILY_SUMMARY_LIMIT = 50;
const DEFAULT_DAILY_REVIEW_LIMIT = 100;
const DEFAULT_MONTHLY_TOKEN_LIMIT = 20_000_000;

const pricesSchema = z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() }));
const pricesSettingSchema = z.string().transform((text, context): ModelPrices => {
  try {
    return pricesSchema.parse(JSON.parse(text));
  } catch {
    context.addIssue({ code: 'custom', message: 'must be JSON like {"my-model":{"input":0.4,"output":1.6}}' });
    return z.NEVER;
  }
});

const settingsSchema = z.object({
  AZDO_ORGANIZATION: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/, 'must be the organization name only'),
  FOUNDRY_ENDPOINT: z.string().regex(/^https:\/\/[^/]+\/openai\/v1\/$/, 'must look like https://<resource>.openai.azure.com/openai/v1/'),
  FOUNDRY_DEPLOYMENT: z.string().min(1),
  AZURE_CLIENT_ID: z.string().min(1).optional(),
  AzureWebJobsStorage__accountName: z.string().regex(/^[a-z0-9]{3,24}$/, 'must be a storage account name'),
  DAILY_SUMMARY_LIMIT: z.coerce.number().int().min(1).default(DEFAULT_DAILY_SUMMARY_LIMIT),
  DAILY_REVIEW_LIMIT: z.coerce.number().int().min(1).default(DEFAULT_DAILY_REVIEW_LIMIT),
  MONTHLY_TOKEN_LIMIT: z.coerce.number().int().min(1).default(DEFAULT_MONTHLY_TOKEN_LIMIT),
  FOUNDRY_DEPLOYMENTS: z.string().default(''),
  MODEL_PRICES: z.preprocess((value) => value || undefined, pricesSettingSchema.optional()),
});

export interface Config {
  readonly organization: string;
  readonly foundryEndpoint: string;
  readonly dailyReviewLimit: number;
  readonly monthlyTokenLimit: number;
  readonly deploymentFor: (feature: Feature) => string;
  /** The deployments an administrator can choose from in the settings. */
  readonly deployments: readonly string[];
  readonly modelPrices: ModelPrices;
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
  // FOUNDRY_DEPLOYMENT_SUMMARY and so on override the default model for one feature.
  const deployments = new Map(FEATURES.map((feature) => [feature, env[`FOUNDRY_DEPLOYMENT_${feature.toUpperCase()}`] || undefined]));
  const deploymentFor = (feature: Feature) => deployments.get(feature) ?? parsed.data.FOUNDRY_DEPLOYMENT;
  const extra = parsed.data.FOUNDRY_DEPLOYMENTS.split(',').map((name) => name.trim()).filter(Boolean);
  return {
    organization: parsed.data.AZDO_ORGANIZATION,
    foundryEndpoint: parsed.data.FOUNDRY_ENDPOINT,
    dailyReviewLimit: parsed.data.DAILY_REVIEW_LIMIT,
    monthlyTokenLimit: parsed.data.MONTHLY_TOKEN_LIMIT,
    deploymentFor,
    deployments: [...new Set([...FEATURES.map(deploymentFor), ...extra])],
    modelPrices: parsed.data.MODEL_PRICES ?? {},
    managedIdentityClientId: parsed.data.AZURE_CLIENT_ID,
    storageAccountName: parsed.data.AzureWebJobsStorage__accountName,
    dailySummaryLimit: parsed.data.DAILY_SUMMARY_LIMIT,
  };
}
