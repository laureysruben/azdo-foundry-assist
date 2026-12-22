// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { createAzdoClient } from '../src/azdoClient';
import { getAccess, requestAssist, sendFeedback } from '../src/backendClient';
import { createAzdoApi } from '../src/azdoApi';
import { createDirectoryClient } from '../src/directoryClient';
import { findProfilePlaces } from '../src/profileForm';
import type { OpenWorkItem } from '../src/workItem';

const text = { type: 'User Story', title: 'T', description: '', reproSteps: '', acceptanceCriteria: '' };
const item: OpenWorkItem = { id: 7, project: 'My Project', areaPath: 'P\\A', iterationPath: 'P\\S1', stored: {}, text };
const reply = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
const azdo = (fetchFn: typeof fetch) => createAzdoClient({ organization: 'our-org', getToken: async () => 'tok', fetchFn });
const sent = (fetchFn: ReturnType<typeof reply>) => {
  const [url, init] = fetchFn.mock.calls[0]!;
  const operations = JSON.parse(String(init?.body)) as { path: string; value: any }[];
  return { url: String(url), headers: new Headers(init?.headers), valueOf: (path: string) => operations.find((o) => o.path === path)?.value };
};

test('creates a linked child item', async () => {
  const fetchFn = reply({ id: 12 });
  const created = await azdo(fetchFn).createChild(item, 'Task', { title: 'Child', description: 'Do <b>', acceptanceCriteria: ['ok'] });
  expect(created).toEqual({ id: 12, url: 'https://dev.azure.com/our-org/My%20Project/_workitems/edit/12' });
  const { url, headers, valueOf } = sent(fetchFn);
  expect(url).toBe('https://dev.azure.com/our-org/My%20Project/_apis/wit/workitems/$Task?api-version=7.1');
  expect(headers.get('content-type')).toBe('application/json-patch+json');
  expect(valueOf('/fields/System.AreaPath')).toBe('P\\A');
  expect(valueOf('/fields/System.Description')).toContain('Do &lt;b&gt;');
  expect(valueOf('/relations/-')).toEqual({ rel: 'System.LinkTypes.Hierarchy-Reverse', url: 'https://dev.azure.com/our-org/_apis/wit/workItems/7' });
});

test('creates a test case whose steps survive parsing', async () => {
  const fetchFn = reply({ id: 13 });
  await azdo(fetchFn).createTestCase(item, { title: 'TC', steps: [{ action: 'Type "a" & <b>', expected: 'Works' }, { action: 'Close', expected: '' }] });
  const { url, valueOf } = sent(fetchFn);
  expect(url).toContain('/$Test%20Case?');
  expect(valueOf('/relations/-').rel).toBe('Microsoft.VSTS.Common.TestedBy-Reverse');
  const xml = new DOMParser().parseFromString(valueOf('/fields/Microsoft.VSTS.TCM.Steps'), 'text/xml');
  expect(xml.documentElement.getAttribute('last')).toBe('3');
  expect([...xml.querySelectorAll('step')].map((s) => [s.getAttribute('id'), s.getAttribute('type')])).toEqual([['2', 'ValidateStep'], ['3', 'ActionStep']]);
  expect(xml.querySelector('parameterizedString')!.textContent).toBe('<P>Type &quot;a&quot; &amp; &lt;b&gt;</P>');
});

test('does not create anything for an unsaved work item', async () => {
  const fetchFn = reply({ id: 1 });
  await expect(azdo(fetchFn).createChild({ ...item, id: 0 }, 'Task', { title: 'x', description: '', acceptanceCriteria: [] })).rejects.toThrow(/Save/);
  expect(fetchFn).not.toHaveBeenCalled();
});

test('passes on why Azure DevOps refused', async () => {
  await expect(azdo(reply({ message: 'TF401: no permission' }, 403)).createChild(item, 'Task', { title: 'x', description: '', acceptanceCriteria: [] })).rejects.toThrow('TF401: no permission');
});

test('suggests a fitting child type', async () => {
  const level = (...names: string[]) => ({ workItemTypes: names.map((name) => ({ name })) });
  const process = { portfolioBacklogs: [level('Epic'), level('Feature')], requirementBacklog: level('User Story'), taskBacklog: level('Task'), bugWorkItems: level('Bug') };
  const suggest = async (type: string) => azdo(reply(process)).getChildTypes({ ...item, text: { ...text, type } });
  expect(await suggest('User Story')).toEqual({ names: ['Task', 'User Story', 'Epic', 'Feature'], suggested: 'Task' });
  expect((await suggest('Bug')).suggested).toBe('Task');
  expect((await suggest('Feature')).suggested).toBe('User Story');
});

test('asks the backend and checks its reply', async () => {
  const good = { result: { criteria: ['a'] }, usage: null, sources: [], problems: ['Code could not be searched (403).'] };
  const fetchFn = reply(good);
  const ask = (fn: typeof fetch) => requestAssist({ backendUrl: 'https://api.test', token: 'tok', feature: 'criteria', projectId: 'p1', workItem: text, workItemId: 7, fetchFn: fn });
  expect(await ask(fetchFn)).toEqual(good);
  expect(String(fetchFn.mock.calls[0]![0])).toBe('https://api.test/api/assist');
  await expect(ask(reply({ result: { criteria: 1 }, usage: null }))).rejects.toThrow(/unexpected/);
  expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body))).toMatchObject({ projectId: 'p1' });
  await expect(ask(reply({}, 403))).rejects.toThrow(/turned off/);
  await expect(ask(reply({}, 429))).rejects.toThrow(/limit/);
  await expect(ask(reply({}, 500))).rejects.toThrow(/not available/);
  await expect(ask(async () => { throw new TypeError('x'); })).rejects.toThrow(/reach/);
});

test('sends counts, and stays silent when that fails', async () => {
  const fetchFn = reply({});
  await sendFeedback('https://api.test', 'tok', { feature: 'tests', shown: 2 }, fetchFn);
  expect(JSON.parse(String(fetchFn.mock.calls[0]![1]?.body))).toEqual({ feature: 'tests', shown: 2 });
  await sendFeedback('https://api.test', 'tok', { feature: 'tests' }, async () => { throw new TypeError('offline'); });
});

test('asks which features are available in a project', async () => {
  const fetchFn = reply({ features: ['gaps'] });
  expect(await getAccess('https://api.test', 'tok', 'p1', undefined, fetchFn)).toEqual(['gaps']);
  expect(String(fetchFn.mock.calls[0]![0])).toBe('https://api.test/api/access?project=p1');
  await expect(getAccess('https://api.test', 'tok', 'p1', 'r1', reply({}, 503))).rejects.toThrow();
});

test('finds the ID of a project by its name', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const fetchFn = reply({ id });
  expect(await azdo(fetchFn).getProjectId('My Project')).toBe(id);
  expect(String(fetchFn.mock.calls[0]![0])).toContain('/_apis/projects/My%20Project');
});

test('reads all projects, page by page', async () => {
  const page = (from: number, count: number) => Response.json({ value: Array.from({ length: count }, (_, i) => ({ id: `P${from + i}`, name: `Project ${from + i}` })) });
  const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(page(0, 200)).mockResolvedValueOnce(page(200, 1));
  const directory = createDirectoryClient({ organization: 'our-org', getToken: async () => 'tok', fetchFn });
  expect(await directory.getProjects()).toHaveLength(201);
  expect(String(fetchFn.mock.calls[1]![0])).toContain('skip=200');
});

test('finds active people and groups', async () => {
  const fetchFn = reply({ value: [
    null, { id: 'A', descriptor: 'd1', providerDisplayName: 'Ann', isActive: true },
    { id: 'B', descriptor: 'd2', providerDisplayName: '[Org]\\Team', isContainer: true }, { id: 'C', descriptor: 'd3', isActive: false },
  ] });
  const directory = createDirectoryClient({ organization: 'our-org', getToken: async () => 'tok', fetchFn });
  expect(await directory.findPeople('a & b')).toEqual([
    { id: 'a', descriptor: 'd1', name: 'Ann', isGroup: false }, { id: 'b', descriptor: 'd2', name: '[Org]\\Team', isGroup: true },
  ]);
  expect(String(fetchFn.mock.calls[0]![0])).toContain('filterValue=a+%26+b');
  await expect(createDirectoryClient({ organization: 'o', getToken: async () => 't', fetchFn: reply({}, 403) }).findPeople('ann')).rejects.toThrow(/403/);
});

test('finds places for the product profile, also without permission for wikis', async () => {
  const make = (wikis: Response) => createAzdoApi({ organization: 'our-org', getToken: async () => 'tok', fetchFn: async (input) =>
    String(input).includes('/wiki/') ? wikis : Response.json({ value: [{ id: 'r1', name: 'web' }, { id: 'w1', name: 'Shop.wiki' }] }) });
  expect(await findProfilePlaces(make(Response.json({ value: [{ repositoryId: 'w1', name: 'Shop.wiki', type: 'projectWiki' }, { repositoryId: 'r1', name: 'web docs', type: 'codeWiki' }] })), 'p')).toEqual([{ id: 'w1', name: 'Wiki: Shop.wiki' }, { id: 'r1', name: 'web' }]);
  expect(await findProfilePlaces(make(Response.json({}, { status: 403 })), 'p')).toHaveLength(2);
});
