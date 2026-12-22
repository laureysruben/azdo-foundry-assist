import { projectSettingsSchema, type ProductLookup } from '@assist/shared';
import { describe, expect, test, vi } from 'vitest';
import { converse } from '../src/assist';
import { createAzdoReader } from '../src/azdoReader';
import type { AskFor } from '../src/modelHandler';
import { loadProductContext, NO_CONTEXT } from '../src/productContext';
import { createProductLookups } from '../src/productLookups';
import { createProfileDraftHandler } from '../src/profileDraft';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const REPOSITORY = '22222222-2222-4222-8222-222222222222';
const root = 'https://dev.azure.com/our-org';
const link = (rel: string, id: number) => ({ rel, url: `${root}/_apis/wit/workItems/${id}` });
const [PARENT, CHILD] = ['System.LinkTypes.Hierarchy-Reverse', 'System.LinkTypes.Hierarchy-Forward'];
const item = (title: string, relations: unknown[] = [], project = 'Shop') => ({ relations, fields: { 'System.TeamProject': project, 'System.WorkItemType': 'Story', 'System.Title': title, 'System.State': 'New', 'System.Description': `<p>About ${title}</p>` } });

const items: Record<number, ReturnType<typeof item>> = {
  1: item('This', [link(PARENT!, 2), link(CHILD!, 3), link('System.LinkTypes.Related', 4), link('System.LinkTypes.Remote.Related', 99), { rel: 'AttachedFile', url: 'https://x/1' }]),
  2: item('Parent', [link(CHILD!, 1), link(CHILD!, 5)]), 3: item('Child'), 4: item('Secret of another project', [], 'Other'), 5: item('Sibling'),
};
const files: Record<string, string> = {
  '/Product.md': 'We sell bikes.', '/README.md': 'Bike shop', '/src/a.ts': `${'x'.repeat(2_000)}applyDiscount()${'y'.repeat(2_000)}`,
  '/keys/a.pem': 'SECRET', '/private/a.ts': 'SECRET', '/.foundry-review.json': '{"exclude":["private"]}',
};
function fakeAzureDevOps(overrides: Record<string, () => Response> = {}) {
  const calls: { url: URL; body: any; headers: Headers }[] = [];
  const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body, headers: new Headers(init?.headers) });
    const path = decodeURIComponent(url.pathname);
    const override = Object.entries(overrides).find(([part]) => path.includes(part));
    if (override) return override[1]();
    const one = /wit\/workitems\/(\d+)$/.exec(path)?.[1];
    if (one) return items[Number(one)] ? Response.json(items[Number(one)]) : Response.json({}, { status: 404 });
    if (path.endsWith('/wit/workitems')) return Response.json({ value: url.searchParams.get('ids')!.split(',').map((id) => (items[Number(id)] ? { id: Number(id), ...items[Number(id)] } : null)) });
    if (path.endsWith('/wiql')) return Response.json({ workItems: [{ id: 2 }] });
    if (path.endsWith('/items') && url.searchParams.has('scopePath')) return Response.json({ value: [{ path: '/', isFolder: true }, { path: '/Deep/er/Page.md' }, { path: '/Product.md' }, { path: '/image.png' }] });
    if (path.endsWith('/items')) { const content = files[url.searchParams.get('path')!]; return content === undefined ? Response.json({}, { status: 404 }) : Response.json({ content }); }
    if (path.endsWith('/git/repositories')) return Response.json({ value: [{ id: REPOSITORY, name: 'web' }] });
    if (path.endsWith('/wiki/wikis')) return Response.json({ value: [{ id: 'w', repositoryId: REPOSITORY, mappedPath: '/' }] });
    if (path.endsWith('/pages')) return url.searchParams.get('path') === '/Price rules/Non-EU' ? Response.json({ content: 'Discounts are 10%.' }) : Response.json({}, { status: 404 });
    if (path.includes('/_apis/projects/')) return Response.json({ name: 'Shop' });
    if (path.endsWith('/workitemsearchresults')) return Response.json({ results: body.searchText === 'nothing' ? [] : [{ fields: { 'system.id': '3' } }, { fields: { 'system.id': '5' } }] });
    if (path.endsWith('/wikisearchresults')) return Response.json({ results: [{ path: '/Price-rules/Non%2DEU.md', wiki: { id: 'w', name: 'Shop.wiki' } }, { path: '/Gone.md', wiki: { id: 'w', name: 'Shop.wiki' }, hits: [{ highlights: ['<highlighthit>Old</highlighthit> rule'] }] }] });
    const file = (name: string) => ({ path: name, repository: { id: REPOSITORY, name: 'web' }, matches: { content: [{ charOffset: 2_000 }] } });
    if (path.endsWith('/codesearchresults')) return Response.json({ results: ['/keys/a.pem', '/private/a.ts', '/src/a.ts'].map(file) });
    throw new Error(`Unexpected call ${path}`);
  });
  return { calls, readAs: createAzdoReader('our-org', fetchFn), read: createAzdoReader('our-org', fetchFn)({ token: 'user-token' }) };
}

describe('background of a work item', () => {
  const settings = projectSettingsSchema.parse({ profile: { repositoryId: REPOSITORY, path: '/Product.md' } });

  test('reads the profile and the related items of the same project, as the caller', async () => {
    const { read, calls } = fakeAzureDevOps();
    const context = await loadProductContext({ read, root, projectId: PROJECT, workItemId: 1, settings, log: vi.fn() });
    expect(context.profile).toBe('We sell bikes.');
    expect(context.related).toEqual([
      { label: '#2', relation: 'parent', type: 'Story', title: 'Parent', state: 'New', description: 'About Parent' },
      { label: '#3', relation: 'child', type: 'Story', title: 'Child', state: 'New' },
      { label: '#5', relation: 'sibling', type: 'Story', title: 'Sibling', state: 'New' },
    ]);
    expect(context.sources.map(({ label }) => label)).toEqual(['profile', '#2', '#3', '#5']);
    expect(context.sources[1]!.url).toBe(`${root}/${PROJECT}/_workitems/edit/2`);
    expect(calls.every(({ headers }) => headers.get('authorization') === 'Bearer user-token')).toBe(true);
  });

  test('reads nothing around a work item of another project', async () => {
    const { read } = fakeAzureDevOps({ '/_apis/projects/': () => Response.json({ name: 'Other' }) });
    expect((await loadProductContext({ read, root, projectId: PROJECT, workItemId: 1, settings, log: vi.fn() })).related).toEqual([]);
  });

  test('goes on without the parts that cannot be read', async () => {
    const { read } = fakeAzureDevOps({ '/items': () => Response.json({}, { status: 403 }), '/wit/': () => new Response(null, { status: 302 }) });
    const log = vi.fn();
    expect(await loadProductContext({ read, root, projectId: PROJECT, workItemId: 1, settings, log })).toEqual(NO_CONTEXT);
    expect(log).toHaveBeenCalledTimes(2);
  });

  test('reads nothing for a new work item without a profile', async () => {
    const { read, calls } = fakeAzureDevOps();
    expect(await loadProductContext({ read, root, projectId: PROJECT, workItemId: 0, settings: projectSettingsSchema.parse({}), log: vi.fn() })).toEqual(NO_CONTEXT);
    expect(calls).toEqual([]);
  });
});

describe('searches', () => {
  const setup = (overrides = {}) => {
    const world = fakeAzureDevOps(overrides);
    return { ...world, run: createProductLookups({ read: world.read, root, projectId: PROJECT, log: vi.fn() }) };
  };

  test('finds work items in this project', async () => {
    const { run, calls } = setup();
    const { text, sources } = await run({ tool: 'workItems', query: 'bike' });
    expect(text).toContain('[#3]\nStory, New: Child\nAbout Child');
    expect(sources.map(({ label }) => label)).toEqual(['#3', '#5']);
    const search = calls.find(({ url }) => url.host === 'almsearch.dev.azure.com')!;
    expect(search.body).toEqual({ searchText: 'bike', $skip: 0, $top: 8, filters: { 'System.TeamProject': ['Shop'] } });
    expect((await run({ tool: 'workItems', query: 'nothing' })).text).toBe('Nothing found.');
  });

  test('reads wiki pages, or the parts that matched', async () => {
    const { text, sources } = await setup().run({ tool: 'wiki', query: 'price' });
    expect(text).toContain('[wiki:/Price rules/Non-EU]\nDiscounts are 10%.');
    expect(text).toContain('Old rule');
    expect(sources[0]!.url).toBe(`${root}/${PROJECT}/_wiki/wikis/Shop.wiki?pagePath=%2FPrice+rules%2FNon-EU`);
  });

  test('shows code around a match, but no secrets or files that the team excluded', async () => {
    const { text, sources } = await setup().run({ tool: 'code', query: 'applyDiscount' });
    expect(text).toContain('applyDiscount()');
    expect(text).not.toContain('SECRET');
    expect(text.length).toBeLessThan(1_200);
    expect(sources.map(({ label }) => label)).toEqual(['web/src/a.ts']);
  });

  test('skips a file that is gone, and wiki pages that the team excluded', async () => {
    const results = [{ path: '/gone.ts' }, { path: '/src/a.ts' }].map((hit) => ({ ...hit, repository: { id: REPOSITORY, name: 'web' } }));
    const { run } = setup({ '/codesearchresults': () => Response.json({ results }), '/wikisearchresults': () => Response.json({ results: [{ path: '/docs/private/Plan.md', wiki: { id: 'w', name: 'Shop.wiki' } }, { path: '/docs/Price-rules/Non%2DEU.md', wiki: { id: 'w', name: 'Shop.wiki' } }] }), '/wiki/wikis': () => Response.json({ value: [{ id: 'w', repositoryId: REPOSITORY, mappedPath: '/docs' }] }) });
    expect((await run({ tool: 'code', query: 'x' })).sources.map(({ label }) => label)).toEqual(['web/src/a.ts']);
    expect((await run({ tool: 'wiki', query: 'x' })).sources.map(({ label }) => label)).toEqual(['wiki:/Price rules/Non-EU']);
  });

  test('shows no code when the exclusions cannot be read', async () => {
    const { run } = setup({ '/items': () => Response.json({}, { status: 500 }) });
    expect(await run({ tool: 'code', query: 'x' })).toEqual({ text: 'Nothing found.', sources: [] });
    expect((await run({ tool: 'code', query: ' ' })).sources).toEqual([]);
  });
});

describe('the conversation', () => {
  const workItem = { type: 'Story', title: 'T', description: '', reproSteps: '', acceptanceCriteria: '' };
  const source = (label: string) => ({ label, title: label, url: 'https://x.test/' });
  const context = { profile: 'We sell bikes.', related: [], sources: [source('profile')] };
  const lookup: ProductLookup = { tool: 'wiki', query: 'price' };
  const gaps = (extra: object) => ({ missingDependencies: [], edgeCases: [], openQuestions: ['Q'], usedSources: [], ...extra });
  const model = (answers: unknown[]) => vi.fn(async (_prompt: { input: string; format?: { schema: any } }, schema: { parse: (value: unknown) => unknown }) => schema.parse(answers.length > 1 ? answers.shift() : answers[0]));
  const options = { feature: 'gaps', workItem, context, settings: { lookups: ['wiki'] }, runLookup: async () => ({ text: 'Discounts are 10%.', sources: [source('wiki:/P')] }) } as const;

  test('searches, then answers with the sources that it was really shown', async () => {
    const ask = model([gaps({ requests: [lookup] }), gaps({ requests: [], usedSources: ['wiki:/P', 'wiki:/P', 'made up'] })]);
    const reply = await converse({ ...options, settings: { lookups: ['wiki'] }, ask: ask as unknown as AskFor });
    expect(reply).toEqual({ result: { missingDependencies: [], edgeCases: [], openQuestions: ['Q'] }, sources: [source('wiki:/P')], problems: [] });
    const [first, second] = ask.mock.calls.map(([prompt]) => prompt);
    expect(first!.format!.schema.properties.requests.items.properties.tool).toMatchObject({ enum: ['wiki'] });
    expect(second!.input.startsWith(first!.input)).toBe(true);
    expect(second!.input).toContain('Discounts are 10%.');
  });

  test.each<[string, object, number]>([
    ['too many rounds', {}, 5],
    ['too much time', { now: (() => { let time = 0; return () => (time += 40_000); })() }, 2],
    ['no searches at all', { runLookup: null }, 1],
  ])('answers without more searches after %s', async (_name, change, calls) => {
    const ask = model([gaps({ requests: [lookup] })]);
    await converse({ ...options, settings: { lookups: ['wiki'] }, ...change, ask: ask as unknown as AskFor });
    expect(ask).toHaveBeenCalledTimes(calls);
    expect(ask.mock.calls.at(-1)![0].format!.schema.properties.requests).toBeUndefined();
  });

  test('stops searching when a round takes too long, but not for other problems', async () => {
    let time = 0;
    const answers = [async () => { time = 120_000; throw new Error('aborted'); }, async () => gaps({ requests: [] })];
    const ask = vi.fn(async () => answers.shift()!());
    const run = () => converse({ ...options, settings: { lookups: ['wiki'] }, now: () => time, ask: ask as unknown as AskFor });
    expect((await run()).result).toMatchObject({ openQuestions: ['Q'] });
    answers.push(async () => { throw new Error('refused'); });
    await expect(run()).rejects.toThrow('refused');
  });

  test('says which search did not work', async () => {
    const { read } = fakeAzureDevOps({ '/_apis/search/': () => Response.json({}, { status: 403 }) });
    const runLookup = createProductLookups({ read, root, projectId: PROJECT, log: vi.fn() });
    const ask = model([gaps({ requests: [lookup, lookup] }), gaps({ requests: [] })]);
    expect((await converse({ ...options, settings: { lookups: ['wiki'] }, runLookup, ask: ask as unknown as AskFor })).problems).toEqual(['The wiki could not be searched (403).']);
  });

  test('drops an improvement with a source that does not exist', async () => {
    const change = (text: string, from: string) => ({ field: 'title', text, reason: 'r', source: from });
    const ask = model([{ changes: [change('a', ''), change('b', '[profile], profile'), change('c', '#404')], usedSources: [] }]);
    const reply = await converse({ ...options, feature: 'improve', settings: { lookups: [] }, runLookup: null, ask: ask as unknown as AskFor });
    expect(reply).toMatchObject({ result: { changes: [{ text: 'a' }, { text: 'b', source: 'profile, profile' }] }, sources: [source('profile')] });
  });
});

test('drafts a profile from README files, the wiki and work items', async () => {
  const { readAs } = fakeAzureDevOps();
  const askModel = vi.fn(async (_prompt: { input: string }) => ({ text: '{"markdown":"# Shop"}', truncated: false, usage: null }));
  const isProjectAdmin = vi.fn(async () => true);
  const recordUsage = vi.fn(async () => undefined);
  const handler = createProfileDraftHandler({
    isProjectAdmin, reserveTokens: async () => true, releaseTokens: async () => undefined, readAs, organization: 'our-org', getProjectSettings: vi.fn(), useDailyLimit: async () => true, recordUsage, log: vi.fn(), modelFor: () => askModel,
    verifyCaller: async () => ({ ok: true, userId: 'u', name: '', descriptor: 'd' }), authorize: async () => ({ ok: true, deployment: 'm', dailyLimit: 5, monthlyTokens: 1_000 }),
  });
  const send = (body: unknown) => handler(new Request('http://x', { method: 'POST', headers: { authorization: 'Bearer t' }, body: JSON.stringify(body) }));
  expect((await send({ projectId: PROJECT })).jsonBody).toMatchObject({ markdown: '# Shop' });
  const material = JSON.parse(askModel.mock.calls[0]![0].input);
  expect(material.readmes).toEqual([{ repository: 'web', text: 'Bike shop' }]);
  expect(material.wiki.map(({ path }: { path: string }) => path)).toEqual(['/Product.md', '/Deep/er/Page.md']);
  expect(material.workItems).toEqual([{ type: 'Story', title: 'Parent', description: 'About Parent' }]);
  expect((await send({ projectId: 'x' })).status).toBe(400);
  isProjectAdmin.mockResolvedValue(false);
  expect((await send({ projectId: PROJECT })).status).toBe(403);
  expect(askModel).toHaveBeenCalledTimes(1);
});
