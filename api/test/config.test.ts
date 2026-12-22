import { expect, test } from 'vitest';
import { loadConfig } from '../src/config';

const valid = {
  AZDO_ORGANIZATION: 'our-org',
  FOUNDRY_ENDPOINT: 'https://res.openai.azure.com/openai/v1/',
  FOUNDRY_DEPLOYMENT: 'my-model',
  AzureWebJobsStorage__accountName: 'stassist',
};

test('reads a valid configuration', () => {
  expect(loadConfig(valid)).toEqual({
    organization: 'our-org', foundryEndpoint: valid.FOUNDRY_ENDPOINT, foundryDeployment: 'my-model', managedIdentityClientId: undefined,
    storageAccountName: 'stassist', dailySummaryLimit: 50,
  });
});

test('reads a custom daily limit', () => {
  expect(loadConfig({ ...valid, DAILY_SUMMARY_LIMIT: '10' }).dailySummaryLimit).toBe(10);
});

test.each([
  ['a missing storage account', { ...valid, AzureWebJobsStorage__accountName: undefined }, 'AzureWebJobsStorage__accountName'],
  ['a daily limit of zero', { ...valid, DAILY_SUMMARY_LIMIT: '0' }, 'DAILY_SUMMARY_LIMIT'],
  ['a daily limit that is not a number', { ...valid, DAILY_SUMMARY_LIMIT: 'many' }, 'DAILY_SUMMARY_LIMIT'],
  ['a missing deployment', { ...valid, FOUNDRY_DEPLOYMENT: undefined }, 'FOUNDRY_DEPLOYMENT'],
  ['an organization that changes the URL path', { ...valid, AZDO_ORGANIZATION: 'a/../b' }, 'AZDO_ORGANIZATION'],
  ['an unencrypted endpoint', { ...valid, FOUNDRY_ENDPOINT: 'http://res.openai.azure.com/openai/v1/' }, 'FOUNDRY_ENDPOINT'],
  ['an endpoint without the v1 path', { ...valid, FOUNDRY_ENDPOINT: 'https://res.openai.azure.com/' }, 'FOUNDRY_ENDPOINT'],
])('names the setting when given %s', (_name, env, setting) => {
  expect(() => loadConfig(env)).toThrow(setting);
});
