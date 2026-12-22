import { expect, test } from 'vitest';
import { loadConfig } from '../src/config';

const valid = {
  AZDO_ORGANIZATION: 'our-org',
  FOUNDRY_ENDPOINT: 'https://res.openai.azure.com/openai/v1/',
  FOUNDRY_DEPLOYMENT: 'my-model',
  AzureWebJobsStorage__accountName: 'stassist',
};

test('reads a valid configuration', () => {
  const config = loadConfig(valid);
  expect(config).toMatchObject({
    organization: 'our-org', foundryEndpoint: valid.FOUNDRY_ENDPOINT, storageAccountName: 'stassist', dailySummaryLimit: 50, modelPrices: {},
  });
  expect(config.deploymentFor('summary')).toBe('my-model');
});

test('lets one feature use another model', () => {
  expect(loadConfig({ ...valid, FOUNDRY_DEPLOYMENT_SUMMARY: 'small' }).deploymentFor('summary')).toBe('small');
  expect(loadConfig({ ...valid, FOUNDRY_DEPLOYMENT_SUMMARY: '' }).deploymentFor('summary')).toBe('my-model');
});

test('lists the models an administrator can choose from', () => {
  expect(loadConfig({ ...valid, FOUNDRY_DEPLOYMENT_REVIEW: 'big', FOUNDRY_DEPLOYMENTS: ' small, my-model,, ' }).deployments).toEqual(['my-model', 'big', 'small']);
});

test('reads model prices', () => {
  expect(loadConfig({ ...valid, MODEL_PRICES: '' }).modelPrices).toEqual({});
  expect(loadConfig({ ...valid, MODEL_PRICES: '{"m":{"input":1,"output":2}}' }).modelPrices).toEqual({ m: { input: 1, output: 2 } });
});

test('reads a custom daily limit', () => {
  expect(loadConfig({ ...valid, DAILY_SUMMARY_LIMIT: '10' }).dailySummaryLimit).toBe(10);
});

test.each([
  ['prices that are not JSON', { ...valid, MODEL_PRICES: 'cheap' }, 'MODEL_PRICES'],
  ['a negative price', { ...valid, MODEL_PRICES: '{"m":{"input":-1,"output":2}}' }, 'MODEL_PRICES'],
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
