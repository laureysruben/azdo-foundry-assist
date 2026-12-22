// @vitest-environment jsdom
import { reviewSettingsSchema, type ReviewSettings } from '@assist/shared';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { createAzdoApi } from '../src/azdoApi';
import { createLinkPicker } from '../src/linkPicker';
import { createReviewFile } from '../src/reviewFile';
import { createReviewSetup } from '../src/reviewSetup';
import { showReviewSetup } from '../src/reviewSetupPage';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const WEB = '22222222-2222-4222-8222-222222222222';
const API = '33333333-3333-4333-8333-333333333333';
const BILLING = '44444444-4444-4444-8444-444444444444';
const file = createReviewFile(null);
const MAIN = [{ repositoryId: WEB, refName: 'refs/heads/main' }];

/** A small Azure DevOps that remembers what the setup does. */
function fakeAzureDevOps(start: { files?: Record<string, string>; staleBranch?: boolean } = {}) {
  const world = { files: { ...start.files } as Record<string, string>, pullRequests: [] as any[], pipelines: [] as any[], policies: [] as any[], pushes: [] as any[], proposed: '' };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const handle = (method: string, path: string, query: URLSearchParams, body: any): Response => {
    const [, repository = '', rest = ''] = /git\/repositories\/([^/]+)\/?(.*)$/.exec(path) ?? [];
    const inProject = (id: string, name: string, extra = {}) => ({ id, name, defaultBranch: 'refs/heads/main', project: { id: PROJECT, name: 'My Project' }, ...extra });
    if (path === '/our-org/_apis/git/repositories') return json({ value: [inProject(BILLING, 'billing', { defaultBranch: 'refs/heads/develop', project: { id: BILLING, name: 'Finance' } }), inProject(WEB, 'web shop'), inProject(API, 'api'), inProject(PROJECT, 'old', { isDisabled: true })] });
    if (path.endsWith('/git/repositories')) return json({ value: [{ id: WEB, name: 'web shop', defaultBranch: 'refs/heads/main' }, { id: API, name: 'api', defaultBranch: 'refs/heads/main' }, { id: PROJECT, name: 'old', isDisabled: true }] });
    if (rest === 'items' && query.get('versionDescriptor.version')) return json({ content: world.proposed });
    if (rest === 'items') return world.files[repository] === undefined ? json({ message: 'TF401174: not found' }, 404) : json({ content: world.files[repository] });
    if (rest === 'refs') return json({ value: [{ name: 'refs/heads/main-old', objectId: 'wrong' }, { name: 'refs/heads/main', objectId: 'tip' }, { name: 'refs/heads/foundry-assist/setup', objectId: 'setup tip' }] });
    if (rest === 'pushes') { if (start.staleBranch) return json({ message: 'TF401028' }, 409); world.pushes.push(body); return json({}, 201); }
    if (rest === 'pullrequests') { world.pullRequests.push({ ...body, pullRequestId: 9, repository: { id: repository } }); return json({ pullRequestId: 9 }, 201); }
    if (path.endsWith('/git/pullrequests')) return json({ value: world.pullRequests });
    if (path.endsWith('/build/definitions')) return json({ value: world.pipelines.filter((p) => p.repository === query.get('repositoryId')) });
    if (method === 'DELETE' && path.includes('/build/definitions/')) { world.pipelines = world.pipelines.filter(({ id }) => !path.endsWith(`/${id}`)); return new Response(null, { status: 204 }); }
    if (path.endsWith('/pipelines')) { world.pipelines.push({ id: 70 + world.pipelines.length, repository: body.configuration.repository.id, process: { yamlFilename: body.configuration.path }, name: body.name, path: body.folder }); return json({ id: world.pipelines.at(-1).id }); }
    if (method === 'GET' && path.endsWith('/policy/configurations')) return json({ value: world.policies });
    if (method === 'POST') { world.policies.push({ ...body, id: 500 }); return json({ id: 500 }); }
    world.policies = world.policies.filter(({ id }) => !path.endsWith(`/${id}`));
    if (method === 'PUT') world.policies.push(body);
    return method === 'PUT' ? json({}) : new Response(null, { status: 204 });
  };
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    return handle(init?.method ?? 'GET', url.pathname, url.searchParams, init?.body ? JSON.parse(String(init.body)) : undefined);
  });
  const setup = createReviewSetup(createAzdoApi({ organization: 'our-org', getToken: async () => 'tok', fetchFn }), 'our-org', { id: PROJECT, name: 'My Project' });
  return { world, setup, fetchFn };
}

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });

async function open(setup: ReturnType<typeof createReviewSetup>, start: unknown = {}) {
  let settings = reviewSettingsSchema.parse(start);
  const client = {
    getReviewSettings: async () => ({ settings, version: 'v1', history: [] }),
    saveReviewSettings: vi.fn(async (_project: string, next: ReviewSettings) => { settings = next; return { settings, version: 'v2', history: [] }; }),
  };
  await showReviewSetup(root, { client, setup, projectId: PROJECT });
  return client;
}
const row = (name: string) => [...root.querySelectorAll('tbody tr')].find((tr) => tr.textContent!.includes(name))!;
const select = (name: string, mode?: string) => {
  const list = row(name).querySelector('select')!;
  if (mode) { list.value = mode; list.dispatchEvent(new Event('change')); } else row(name).querySelector('input')!.checked = true;
};
const click = (text: string) => [...root.querySelectorAll('button')].find((button) => button.textContent === text)!.click();
const message = () => root.querySelector('[role=status]')!.textContent;

describe('the review setup page', () => {
  test('goes from nothing to a working review', async () => {
    const { world, setup } = fakeAzureDevOps();
    await open(setup);
    expect(root.textContent).not.toContain('old');
    expect(row('web shop').textContent).toContain('Not set up');
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('https://dev.azure.com/our-org/My%20Project/_git/web%20shop/pullrequest/9'));
    expect(world.pushes[0].refUpdates).toEqual([{ name: 'refs/heads/foundry-assist/setup', oldObjectId: 'tip' }]);
    expect(world.pushes[0].commits[0].changes[0]).toMatchObject({ changeType: 'add', item: { path: '/foundry-review.yml' }, newContent: { content: file } });
    expect(row('web shop').querySelector('a')!.href).toContain('/pullrequest/9');
    expect(row('api').textContent).toContain('Not set up');

    world.pullRequests = [];
    world.files[WEB] = file.replaceAll('\n', '\r\n');
    await open(setup);
    expect(row('web shop').textContent).toContain('not finished');
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toBe('web shop: ready.'));
    expect(world.pipelines).toMatchObject([{ name: 'AI review - web shop', repository: WEB }]);
    expect(world.policies).toMatchObject([{ isBlocking: false, isEnabled: true, settings: { buildDefinitionId: 70, manualQueueOnly: false, scope: [{ repositoryId: WEB, refName: 'refs/heads/main' }] } }]);
    expect(row('web shop').textContent).toContain('Working');
  });

  test('changes the policy with the mode, and keeps other changes to it', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: file } });
    world.pipelines = [{ id: 70, repository: WEB, process: { yamlFilename: 'Foundry-Review.yml' } }, { id: 71, repository: WEB, process: { yamlFilename: 'build.yml' } }];
    world.policies = [{ id: 1, isEnabled: true, isBlocking: false, settings: { buildDefinitionId: 70, manualQueueOnly: false, filenamePatterns: ['/src/*'], scope: MAIN } }, { id: 2, isEnabled: true, settings: { buildDefinitionId: 71 } }];
    const client = await open(setup, { repositories: { [API]: { mode: 'every' } } });
    expect(row('web shop').textContent).toContain('Working');
    select('web shop', 'request');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toBe('web shop: Working'));
    expect(client.saveReviewSettings.mock.calls[0]![1].repositories).toEqual({ [WEB]: { mode: 'request', linked: [] }, [API]: { mode: 'every', linked: [] } });
    expect(world.policies.find(({ id }) => id === 1)).toMatchObject({ isBlocking: false, settings: { manualQueueOnly: true, filenamePatterns: ['/src/*'] } });
    select('web shop', 'off');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toBe('web shop: Off'));
    expect(world.policies.find(({ id }) => id === 1)).toMatchObject({ isEnabled: false, settings: { filenamePatterns: ['/src/*'] } });
    expect(world.policies.find(({ id }) => id === 2)).toMatchObject({ isEnabled: true });
    world.policies.push({ id: 3, isEnabled: false, settings: { buildDefinitionId: 70, manualQueueOnly: true, scope: [{ repositoryId: WEB, refName: 'refs/heads/release' }] } });
    await open(setup, { repositories: { [WEB]: { mode: 'off' } } });
    select('web shop', 'every');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toBe('web shop: Working'));
    expect(world.policies.find(({ id }) => id === 3)).toMatchObject({ isEnabled: true, settings: { manualQueueOnly: false } });
    expect(world.policies.find(({ id }) => id === 1)).toMatchObject({ isEnabled: true, settings: { manualQueueOnly: false } });
    expect(world.pipelines).toHaveLength(2);
  });

  test('deletes only what it made, and only after confirming', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: file, [API]: file } });
    const pipeline = { process: { yamlFilename: '/foundry-review.yml' }, path: '\\Foundry Assist' };
    world.pipelines = [{ ...pipeline, id: 70, name: 'AI review - web shop', repository: WEB }, { ...pipeline, id: 72, name: 'By hand', path: '\\', repository: WEB }, { ...pipeline, id: 73, name: 'AI review - api', repository: API }];
    world.policies = [{ id: 1, isEnabled: true, settings: { buildDefinitionId: 70, scope: MAIN } }, { id: 2, isEnabled: true, settings: { buildDefinitionId: 72 } }];
    await open(setup);
    click('Remove from selected');
    expect(message()).toContain('Select');
    select('web shop');
    click('Remove from selected');
    expect(message()).toContain('policies: AI review - web shop. It cannot be undone');
    expect(root.querySelector('fieldset')!.disabled).toBe(true);
    select('api', 'every'); // must not add this repository any more
    click('Delete policies and pipelines');
    await vi.waitFor(() => expect(message()).toContain('removed'));
    expect(world.pipelines.map(({ id }) => id)).toEqual([72, 73]);
    expect(world.policies.map(({ id }) => id)).toEqual([2]);
  });

  test('changes when reviews start, even when the file still needs a pull request', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: 'trigger: none' } });
    world.pipelines = [{ id: 70, repository: WEB, process: { yamlFilename: 'foundry-review.yml' } }];
    world.policies = [{ id: 1, isEnabled: true, settings: { buildDefinitionId: 70, scope: MAIN } }, { id: 2, isEnabled: true, settings: { buildDefinitionId: 70, manualQueueOnly: true, scope: [{ repositoryId: WEB, refName: 'refs/heads/release' }] } }];
    const client = await open(setup);
    expect(row('web shop').textContent).toContain('at another moment');
    select('api', 'every');
    row('api').querySelector('input')!.checked = false;
    select('web shop', 'request');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('merge this pull request'));
    expect(world.policies.map(({ settings }) => settings.manualQueueOnly)).toEqual([true, true]);
    expect(client.saveReviewSettings.mock.calls[0]![1].repositories).toEqual({ [WEB]: { mode: 'request', linked: [] } });
  });

  test('links other repositories, and asks for a new pipeline file', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: file } });
    const client = await open(setup);
    const cell = row('web shop').querySelectorAll('td')[2]!;
    const box = (name: string) => [...cell.querySelectorAll('label')].find((label) => label.textContent!.trim() === name)!.querySelector('input')!;
    const press = (text: string) => [...cell.querySelectorAll('button')].find((button) => button.textContent === text)!.click();
    press('Choose');
    expect([...cell.querySelectorAll('label')].map((label) => label.textContent!.trim())).toEqual(['api', 'Finance/billing']);
    press('Link everything in this project');
    expect(cell.querySelector('.warning')!.textContent).toBe('');
    box('Finance/billing').click();
    expect(cell.querySelector('.warning')!.textContent).toContain('administrator must');
    expect(cell.querySelector('span')!.textContent).toBe('api, Finance/billing');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('merge this pull request'));
    const linked = [{ id: API, projectId: PROJECT, name: 'api', branch: 'refs/heads/main' }, { id: BILLING, projectId: BILLING, name: 'Finance/billing', branch: 'refs/heads/develop' }];
    expect(client.saveReviewSettings.mock.calls[0]![1].repositories[WEB]).toEqual({ mode: 'first', linked });
    const content: string = world.pushes[0].commits[0].changes[0].newContent.content;
    expect(content).toContain(`resources:
  repositories:
    - repository: linked1
      type: git
      name: "api"
      ref: "refs/heads/main"
    - repository: linked2
      type: git
      name: "Finance/billing"
      ref: "refs/heads/develop"
pool:
  vmImage: ubuntu-latest
workspace:
  clean: resources
steps:`);
    expect(content).toContain(`  - checkout: linked2
    fetchDepth: 1
    path: s/linked-${BILLING}
    continueOnError: true
  - task: FoundryReview@0`);
  });

  test('updates an open setup pull request with new links, but not twice', async () => {
    const { world, setup } = fakeAzureDevOps({ files: {} });
    await open(setup);
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('/pullrequest/9'));
    world.proposed = file;
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('merge the pull request first'));
    const press = (text: string) => [...row('web shop').querySelectorAll('button')].find((button) => button.textContent === text)!.click();
    press('Choose');
    press('Link everything in this project');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('again after its update'));
    expect(world.pushes).toHaveLength(2);
    expect(world.pushes[1].refUpdates).toEqual([{ name: 'refs/heads/foundry-assist/setup', oldObjectId: 'setup tip' }]);
  });

  test('notices a linked repository that was renamed or is gone', async () => {
    const old = { id: API, projectId: PROJECT, name: 'old api', branch: 'refs/heads/main' };
    const gone = { ...old, id: PROJECT, name: 'gone' };
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: createReviewFile(null, [old]) } });
    world.pipelines = [{ id: 70, repository: WEB, process: { yamlFilename: 'foundry-review.yml' } }];
    world.policies = [{ id: 1, isEnabled: true, settings: { buildDefinitionId: 70, scope: MAIN } }];
    await open(setup, { repositories: { [WEB]: { linked: [old, gone] } } });
    expect(row('web shop').textContent).toContain('differs');
    expect(row('web shop').querySelector('span')!.textContent).toBe('api, gone (not found, or you cannot open it)');
  });

  test('allows no more links than a review can read', async () => {
    const link = (index: number) => ({ id: `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`, projectId: BILLING, name: `Finance/r${index}`, branch: 'refs/heads/main' });
    const picker = createLinkPicker({ repository: { id: WEB, name: 'web shop' }, projectId: PROJECT, linked: Array.from({ length: 19 }, (_, i) => link(i)), linkable: Array.from({ length: 90 }, (_, i) => link(i)), onChange: vi.fn() });
    root.append(picker.element);
    picker.element.querySelector('button')!.click();
    expect(picker.element.textContent).toContain('more. Use the filter.');
    const filter = picker.element.querySelector<HTMLInputElement>('input[type=text]')!;
    filter.value = 'R88';
    filter.dispatchEvent(new Event('input'));
    const boxes = [...picker.element.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(boxes).toHaveLength(20);
    boxes[19]!.click();
    expect(picker.element.textContent).toContain('At most 19');
    expect(picker.value()).toHaveLength(19);
  });

  test('is not working without a policy on the default branch', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: file } });
    world.pipelines = [{ id: 70, repository: WEB, process: { yamlFilename: 'foundry-review.yml' } }];
    world.policies = [{ id: 2, isEnabled: true, settings: { buildDefinitionId: 70, scope: [{ repositoryId: WEB, refName: 'refs/heads/release' }] } }];
    await open(setup);
    expect(row('web shop').textContent).toContain('not finished');
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(row('web shop').textContent).toContain('Working'));
    expect(world.policies).toHaveLength(2);
  });

  test('offers a new file when the agent pool changes', async () => {
    const { world, setup } = fakeAzureDevOps({ files: { [WEB]: file } });
    await open(setup, { pool: 'Our "own" pool: x' });
    expect(row('web shop').textContent).toContain('differs');
    select('web shop');
    click('Save and set up selected');
    await vi.waitFor(() => expect(world.pushes).toHaveLength(1));
    expect(world.pushes[0].commits[0].changes[0]).toMatchObject({ changeType: 'edit', newContent: { content: expect.stringContaining('name: "Our \\"own\\" pool: x"') } });
  });

  test('explains a branch that is left over, and does nothing when saving fails', async () => {
    const stale = fakeAzureDevOps({ staleBranch: true });
    await open(stale.setup);
    select('api');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('api: The branch foundry-assist/setup is left'));
    const { setup, world } = fakeAzureDevOps();
    const client = await open(setup);
    client.saveReviewSettings.mockRejectedValueOnce(new Error('Someone else changed'));
    select('api');
    click('Save and set up selected');
    await vi.waitFor(() => expect(message()).toContain('Someone else changed'));
    expect(world.pushes).toEqual([]);
  });

  test('shows why the repositories cannot be loaded', async () => {
    const { setup } = fakeAzureDevOps();
    await showReviewSetup(root, { setup, projectId: PROJECT, client: { getReviewSettings: async () => { throw new Error('Only administrators.'); }, saveReviewSettings: vi.fn() } });
    expect(root.textContent).toContain('Only administrators.');
  });
});
