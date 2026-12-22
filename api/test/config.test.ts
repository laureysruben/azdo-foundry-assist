import { expect, test } from 'vitest';
import { loadConfig } from '../src/config';

const valid = {
  AZDO_ORGANIZATION: 'our-org',
  FOUNDRY_ENDPOINT: 'https://res.openai.azure.com/openai/v1/',
  FOUNDRY_DEPLOYMENT: 'my-model',
};

test('reads a valid configuration', () => {
  expect(loadConfig(valid)).toEqual({
    organization: 'our-org', foundryEndpoint: valid.FOUNDRY_ENDPOINT, foundryDeployment: 'my-model', managedIdentityClientId: undefined,
  });
});

test.each([
  ['a missing deployment', { ...valid, FOUNDRY_DEPLOYMENT: undefined }, 'FOUNDRY_DEPLOYMENT'],
  ['an organization that changes the URL path', { ...valid, AZDO_ORGANIZATION: 'a/../b' }, 'AZDO_ORGANIZATION'],
  ['an unencrypted endpoint', { ...valid, FOUNDRY_ENDPOINT: 'http://res.openai.azure.com/openai/v1/' }, 'FOUNDRY_ENDPOINT'],
  ['an endpoint without the v1 path', { ...valid, FOUNDRY_ENDPOINT: 'https://res.openai.azure.com/' }, 'FOUNDRY_ENDPOINT'],
])('names the setting when given %s', (_name, env, setting) => {
  expect(() => loadConfig(env)).toThrow(setting);
});
