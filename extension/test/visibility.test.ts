import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
// @ts-expect-error The build script is plain JavaScript.
import { forPublisher } from '../publisherManifest.mjs';
import { createAzdoApi } from '../src/azdoApi';
import { createVisibility } from '../src/visibility';

const setup = (refuse: (url: string) => boolean = () => false) => {
  const fetchFn = vi.fn<typeof fetch>(async (url) => (refuse(String(url)) ? Response.json({ message: 'No access' }, { status: 403 }) : Response.json({ state: 'enabled' })));
  const visibility = createVisibility(createAzdoApi({ organization: 'our-org', getToken: async () => 'tok', fetchFn }), 'pub.ext');
  const states = () => Object.fromEntries(fetchFn.mock.calls.map(([url, init]) => [String(url).split('/FeatureStates/')[1]!.split('?')[0], JSON.parse(String(init?.body)).state]));
  return { fetchFn, visibility, states };
};

test('follows the organization settings, also for projects that are not in the list', async () => {
  const { fetchFn, visibility, states } = setup();
  await visibility.followOrganization({ enabledByDefault: false, exceptions: { p1: true, hidden: true } }, ['p1', 'p2']);
  expect(states()).toEqual({
    'host/pub.ext.available-in-project': 'disabled',
    'host/project/p1/pub.ext.available-in-project': 'enabled',
    'host/project/p2/pub.ext.available-in-project': 'disabled',
    'host/project/hidden/pub.ext.available-in-project': 'enabled',
  });
  const [url, init] = fetchFn.mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ featureId: 'pub.ext.available-in-project', scope: { settingScope: '', userScoped: false }, state: 'disabled' });
  expect([String(url).startsWith('https://dev.azure.com/our-org/_apis/FeatureManagement/'), init?.method]).toEqual([true, 'PATCH']);
  expect(String(url)).toContain('api-version=7.1-preview.1');
});

test('follows the settings of one project with its own switch', async () => {
  const { fetchFn, visibility, states } = setup();
  await visibility.followProject('p1', false);
  expect(states()).toEqual({ 'host/project/p1/pub.ext.used-in-project': 'disabled' });
  expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body)).scope).toEqual({ settingScope: 'project', userScoped: false });
});

test('tries every project, and says for how many it failed', async () => {
  const { fetchFn, visibility } = setup((url) => url.includes('/p2/'));
  const ids = Array.from({ length: 25 }, (_, index) => `p${index}`);
  await expect(visibility.followOrganization({ enabledByDefault: true, exceptions: {} }, ids)).rejects.toThrow(/1 of 26.*No access/s);
  expect(fetchFn).toHaveBeenCalledTimes(26);
});

test('everything outside the settings depends on both switches of the published extension', () => {
  const source = readFileSync(new URL('../vss-extension.json', import.meta.url), 'utf8');
  const manifest = forPublisher(source, 'my-company');
  const find = (id: string) => manifest.contributions.find((contribution: { id: string }) => contribution.id === id);
  expect(manifest.publisher).toBe('my-company');
  for (const id of ['work-item-summary', 'review-tab', 'review-menu']) {
    expect(find(id).constraints.map((constraint: any) => constraint.properties.featureId)).toEqual(['my-company.azdo-foundry-assist.available-in-project', 'my-company.azdo-foundry-assist.used-in-project']);
  }
  // Without these nobody could turn the assistant on again, and pipelines would fail.
  for (const id of ['settings-hub', 'project-settings-hub', 'review-task']) expect(find(id).constraints).toBeUndefined();
  expect([find('available-in-project'), find('used-in-project')].map(({ type, properties }) => [type, properties.defaultState, properties.userConfigurable])).toEqual([['ms.vss-web.feature', true, false], ['ms.vss-web.feature', true, false]]);
  expect([find('available-in-project'), find('used-in-project')].map(({ properties }) => properties.hostScopes)).toEqual([['project', null], ['project']]);
  expect(() => forPublisher(source, undefined)).toThrow('--publisher');
});
