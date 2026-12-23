import { RestError } from '@azure/data-tables';
import { organizationSettingsSchema, projectSettingsSchema } from '@assist/shared';
import { describe, expect, test, vi } from 'vitest';
import { createAccessHandler, createReviewPlanHandler, createSettingsHandler } from '../src/settings';
import { createSettingsStore, describeChanges, type SettingsTable } from '../src/settingsStore';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const [ORG, ONE] = [{ kind: 'organization' }, { kind: 'project', projectId: PROJECT }] as const;
const restError = (statusCode: number) => new RestError('storage error', { statusCode });
const defaults = organizationSettingsSchema.parse({});

/** Like Azure Table storage: a transaction writes everything or nothing, and stale writes are refused. */
function fakeTable() {
  const rows = new Map<string, any>();
  let etag = 0;
  const keyOf = (row: any) => `${row.partitionKey}/${row.rowKey}`;
  const table = {
    createTable: async () => undefined,
    getEntity: async (partition: string, row: string) => {
      const found = rows.get(`${partition}/${row}`);
      if (!found) throw restError(404);
      return found;
    },
    submitTransaction: vi.fn(async (actions: any[]) => {
      for (const [kind, row, , options] of actions) {
        if (kind === 'create' && rows.has(keyOf(row))) throw restError(409);
        if (kind === 'update' && rows.get(keyOf(row))?.etag !== options.etag) throw restError(412);
      }
      for (const [, row] of actions) rows.set(keyOf(row), { ...row, etag: `v${(etag += 1)}` });
    }),
    listEntities: ({ queryOptions: { filter } }: any) => ({
      byPage: async function* ({ maxPageSize }: { maxPageSize: number }) {
        const partition = /PartitionKey eq '([^']+)'/.exec(filter)![1];
        const found = [...rows.values()].filter((r) => r.partitionKey === partition && r.rowKey.startsWith('history-'));
        yield found.sort((a, b) => (a.rowKey < b.rowKey ? -1 : 1)).slice(0, maxPageSize);
      },
    }),
  };
  return { rows, table: table as unknown as SettingsTable, submit: table.submitTransaction };
}

describe('settings store', () => {
  test('returns the defaults until something is saved', async () => {
    const store = createSettingsStore(fakeTable().table);
    expect(await store.getOrganization()).toEqual({ settings: defaults, version: null });
    expect(await store.getHistory(ORG)).toEqual([]);
  });

  test('refuses to overwrite a change it has not seen', async () => {
    const store = createSettingsStore(fakeTable().table);
    expect(await store.save(ORG, defaults, null, 'Ann')).toBe('saved');
    expect(await store.save(ORG, defaults, null, 'Bob')).toBe('changed meanwhile');
    const { version } = await store.getOrganization();
    const both = await Promise.all([store.save(ORG, defaults, version, 'Ann'), store.save(ORG, defaults, version, 'Bob')]);
    expect(both.sort()).toEqual(['changed meanwhile', 'saved']);
    expect(await store.getHistory(ORG)).toHaveLength(2);
  });

  test('keeps projects apart, and shows the newest changes first', async () => {
    let time = Date.parse('2026-12-22T12:00:00Z');
    const store = createSettingsStore(fakeTable().table, () => new Date((time += 1_000)));
    const project = projectSettingsSchema.parse({ enabled: false });
    await store.save(ONE, project, null, 'Ann');
    await store.save(ONE, projectSettingsSchema.parse({}), (await store.getProject(PROJECT)).version, 'Bob');
    const history = await store.getHistory(ONE);
    expect(history.map(({ by, changes }) => [by, changes])).toEqual([['Bob', ['enabled: false → true']], ['Ann', ['enabled: true → false']]]);
    expect(await store.getHistory(ORG)).toEqual([]);
  });

  test('throws when storage fails or holds something unreadable', async () => {
    const { table, rows, submit } = fakeTable();
    const store = createSettingsStore(table);
    submit.mockRejectedValueOnce(restError(500));
    await expect(store.save(ORG, defaults, null, 'Ann')).rejects.toThrow();
    rows.set('organization/current', { part0: '{"features":{"summary":{"enabled":"no"}}}', etag: 'x' });
    await expect(store.getOrganization()).rejects.toThrow();
  });

  test('keeps settings that are longer than one table property', async () => {
    const store = createSettingsStore(fakeTable().table);
    const exceptions = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`${String(i).padStart(8, '0')}${PROJECT.slice(8)}`, false]));
    const long = { ...defaults, projects: { enabledByDefault: true, exceptions } };
    await store.save(ORG, long, null, 'Ann');
    expect((await store.getOrganization()).settings).toEqual(long);
    await store.save(ORG, defaults, (await store.getOrganization()).version, 'Ann');
    expect((await store.getOrganization()).settings).toEqual(defaults);
  });

  test('describes changes in people and long lists', () => {
    const group = { id: 'x', name: 'Team', descriptor: 'd', isGroup: true };
    expect(describeChanges({ access: null }, { access: [group] })).toEqual(['access: default → Team']);
    const people = Array.from({ length: 40 }, (_, i) => ({ ...group, id: String(i), name: `Someone with a long name ${i}` }));
    expect(describeChanges({ access: people }, { access: [...people.slice(1), group] })).toEqual(['access: added Team; removed Someone with a long name 0']);
    expect(describeChanges({ access: [group] }, { access: [{ ...group, id: 'y' }] })).toEqual(['access: added Team; removed Team']);
    expect(describeChanges({ rules: '' }, { rules: 'x\ny' })).toEqual(['rules: changed']);
    expect(describeChanges({ rules: 'x'.repeat(200) }, { rules: '' })).toEqual(['rules: changed']);
    const many = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i, true]));
    expect(describeChanges({}, many)).toHaveLength(51);
  });
});

describe('settings endpoints', () => {
  const setup = ({ organizationAdmin = true, projectAdmin = true } = {}) => {
    const store = createSettingsStore(fakeTable().table);
    const log = vi.fn();
    const handler = createSettingsHandler({
      verifyCaller: async () => ({ ok: true, userId: 'u', name: 'Ann', descriptor: 'd' }), store, log,
      directory: { isOrganizationAdmin: async () => organizationAdmin, isProjectAdmin: async () => projectAdmin },
      config: { deployments: ['small'], dailySummaryLimit: 50, dailyReviewLimit: 100, monthlyTokenLimit: 1_000 },
    });
    const send = (method: 'GET' | 'PUT', query = '', body?: unknown) =>
      handler(method)(new Request(`http://x/api/settings${query}`, { method, headers: { authorization: 'Bearer t' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    return { send, store, log };
  };

  test('saves and returns the settings of the organization with their history', async () => {
    const { send } = setup();
    expect((await send('GET')).jsonBody).toEqual({ settings: defaults, version: null, history: [], deployments: ['small'], defaults: { requests: 50, reviews: 100, monthlyTokens: 1_000 } });
    const settings = { ...defaults, projects: { enabledByDefault: false, exceptions: {} } };
    const saved = await send('PUT', '', { settings, version: null });
    expect(saved.jsonBody).toMatchObject({ settings, history: [{ by: 'Ann', changes: ['projects.enabledByDefault: true → false'] }] });
    expect((await send('PUT', '', { settings, version: null })).status).toBe(409);
  });

  test('shows a project what the organization allows there', async () => {
    const { send, store } = setup({ organizationAdmin: false });
    await store.save(ORG, organizationSettingsSchema.parse({ features: { gaps: { enabled: false } } }), null, 'Ann');
    const reply = await send('PUT', `?project=${PROJECT}`, { settings: { enabled: true, disabledFeatures: ['tests'] }, version: null });
    expect(reply.jsonBody.settings.disabledFeatures).toEqual(['tests']);
    expect(reply.jsonBody.available).toContain('tests');
    expect(reply.jsonBody.available).not.toContain('gaps');
  });

  test('keeps the review settings of a project apart from its other settings', async () => {
    const { send, store } = setup({ organizationAdmin: false });
    const settings = { pool: 'Our agents', repositories: { [PROJECT]: { mode: 'every', linked: [] } } };
    expect((await send('PUT', `?project=${PROJECT}&part=reviews`, { settings, version: null })).jsonBody).toMatchObject({ settings, history: [{ by: 'Ann' }] });
    expect((await store.getProject(PROJECT)).version).toBeNull();
    expect((await send('GET', `?project=${PROJECT}&part=other`)).status).toBe(400);
    expect((await send('GET', '?part=reviews')).status).toBe(400);
  });

  test('refuses people who are not administrator', async () => {
    const { send, store } = setup({ organizationAdmin: false, projectAdmin: false });
    for (const query of ['', `?project=${PROJECT}`, `?project=${PROJECT}&part=reviews`]) {
      expect((await send('GET', query)).status).toBe(403);
      expect((await send('PUT', query, { settings: {}, version: null })).status).toBe(403);
    }
    expect((await store.getOrganization()).version).toBeNull();
  });

  test.each([
    ['a project that is not an ID', '?project=other', { settings: {}, version: null }, 400],
    ['something else', '', 'nonsense', 400],
    ['no version', '', { settings: {} }, 400],
    ['an unknown model', '', { settings: { features: { summary: { deployment: 'huge' } } }, version: null }, 400],
    ['a limit of zero', '', { settings: { dailyLimits: { requests: 0 } }, version: null }, 400],
    ['a very long body', '', 'x'.repeat(500_000), 413],
  ])('refuses %s', async (_name, query, body, status) => {
    const { send, store } = setup();
    expect((await send('PUT', query, body)).status).toBe(status);
    expect((await store.getOrganization()).version).toBeNull();
  });

  test('reports trouble without details', async () => {
    const { send, store } = setup();
    vi.spyOn(store, 'getOrganization').mockRejectedValue(new Error('SECRET'));
    const reply = await send('GET');
    expect(reply.status).toBe(503);
    expect(JSON.stringify(reply.jsonBody)).not.toContain('SECRET');
  });
});

test('tells which features someone can use', async () => {
  const ask = async (query: string, featuresFor: () => Promise<'summary'[]>) =>
    createAccessHandler({ verifyCaller: async () => ({ ok: true, userId: 'u', name: '', descriptor: 'd' }), policy: { featuresFor, planReview: vi.fn() }, log: vi.fn() })(
      new Request(`http://x/api/access${query}`, { headers: { authorization: 'Bearer t' } }));
  expect((await ask(`?project=${PROJECT}`, async () => ['summary'])).jsonBody).toEqual({ features: ['summary'] });
  expect((await ask('', async () => ['summary'])).status).toBe(400);
  expect((await ask(`?project=${PROJECT}`, async () => { throw new Error('down'); })).status).toBe(503);
});

test('tells a pipeline how to review, or refuses', async () => {
  const ask = async (planReview: Parameters<typeof createReviewPlanHandler>[0]['policy']['planReview'], query = `?project=${PROJECT}&repository=${PROJECT}`) =>
    createReviewPlanHandler({ verifyCaller: async () => ({ ok: true, userId: 'u', name: '', descriptor: 'd' }), policy: { featuresFor: vi.fn(), planReview }, log: vi.fn() })(
      new Request(`http://x/api/review/plan${query}`, { headers: { authorization: 'Bearer t' } }));
  expect((await ask(async () => ({ ok: true, mode: 'every', linked: [], instructions: 'Use cents.' }))).jsonBody).toEqual({ mode: 'every', linked: [], instructions: 'Use cents.' });
  expect((await ask(async () => ({ ok: false, reason: 'turned off' }))).status).toBe(403);
  expect((await ask(async () => ({ ok: false, reason: 'not a pipeline' }))).jsonBody).toEqual({ message: expect.stringContaining('(d) as a pipeline') });
  expect((await ask(async () => { throw new Error('down'); })).status).toBe(503);
  expect((await ask(vi.fn(), `?project=${PROJECT}`)).status).toBe(400);
});
