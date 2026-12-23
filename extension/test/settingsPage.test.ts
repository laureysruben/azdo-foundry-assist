// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { createAdminClient, type AdminClient } from '../src/adminClient';
import { showSettingsPage } from '../src/settingsPage';

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });

const PLACE = { requests: 2, inputTokens: 7, outputTokens: 1, estimatedCost: 0.5 };
const usage = { days: 30, month: { tokens: 900, limit: 1_000 }, places: [{ ...PLACE, projectId: 'p1', repositoryId: 'r1' }, { ...PLACE, projectId: 'p2', repositoryId: null }], outcomes: [{ feature: 'improve', shown: 9, accepted: 4, edited: 2 }], rows: [
  { feature: 'summary', deployment: 'm', requests: 3, inputTokens: 1200, outputTokens: 90, estimatedCost: 0.0123 },
  { feature: 'summary', deployment: '<b>x</b>', requests: 1, inputTokens: 5, outputTokens: 5, estimatedCost: null },
] };
const status = (ok: boolean) => ({ organization: 'our-org', models: [{ deployment: 'm', features: ['summary'], ok }] });
const client = (overrides: Partial<AdminClient> = {}): AdminClient => ({
  getStatus: async () => status(true), getUsage: async () => usage,
  getOrganizationSettings: async () => { throw new Error('Only administrators.'); }, saveOrganizationSettings: vi.fn(), getProjectSettings: vi.fn(), saveProjectSettings: vi.fn(), getReviewSettings: vi.fn(), saveReviewSettings: vi.fn(), draftProfile: vi.fn(), ...overrides,
});
const directory = { getProjects: async () => [{ id: 'p1', name: 'Shop' }], getRepositories: async () => [{ id: 'r1', name: 'web' }], findPeople: async () => [] };
const visibility = { followOrganization: vi.fn() };
const clickTest = () => root.querySelector('button')!.click();
const message = () => root.querySelector('[role=status]')!.textContent;

test('shows usage, and does not call a model until asked', async () => {
  const getStatus = vi.fn(async () => status(true));
  await showSettingsPage(root, 'https://api.test', client({ getStatus }), directory, visibility);
  expect(root.textContent).toContain('0.0123');
  expect(root.textContent).toContain('No price set');
  const rows = [...root.querySelectorAll('tr')].map((row) => row.textContent);
  expect(rows).toContain('improve9423');
  expect(rows.slice(-2)).toEqual(['ShopReviews of web2710.5000', 'p2Work items2710.5000']);
  expect(root.querySelector('.warning')!.textContent).toContain('900 of');
  expect(root.querySelector('b')).toBeNull();
  expect(getStatus).not.toHaveBeenCalled();
});

test('still shows usage to people who cannot change settings', async () => {
  await showSettingsPage(root, 'https://api.test', client(), directory, visibility);
  expect(root.textContent).toContain('Only administrators.');
  expect(root.textContent).toContain('0.0123');
});

test('tests the connection', async () => {
  await showSettingsPage(root, 'https://api.test', client(), directory, visibility);
  clickTest();
  await vi.waitFor(() => expect(message()).toBe('Everything works.'));
  expect(root.textContent).toContain('our-org');
});

test('says when a model does not respond', async () => {
  await showSettingsPage(root, 'https://api.test', client({ getStatus: async () => status(false) }), directory, visibility);
  clickTest();
  await vi.waitFor(() => expect(message()).toMatch(/deployment name/));
});

test('shows errors in place', async () => {
  const fail = async () => { throw new Error('Not today.'); };
  await showSettingsPage(root, 'https://api.test', client({ getStatus: fail, getUsage: fail }), directory, visibility);
  expect(root.textContent).toContain('Not today.');
  clickTest();
  await vi.waitFor(() => expect(message()).toBe('Not today.'));
  expect(root.querySelector('button')!.disabled).toBe(false);
});

test('says when there is no usage yet', async () => {
  await showSettingsPage(root, 'https://api.test', client({ getUsage: async () => ({ days: 30, month: { tokens: 0, limit: 5 }, places: [], rows: [], outcomes: [] }) }), directory, visibility);
  expect(root.textContent).toContain('No requests in the last 30 days');
});

test('the client sends the token and checks replies', async () => {
  const reply = (body: unknown, init?: ResponseInit) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), init));
  const make = (fetchFn: typeof fetch) => createAdminClient({ backendUrl: 'https://api.test', getToken: async () => 'tok', fetchFn });
  const ok = reply(usage);
  expect(await make(ok).getUsage()).toEqual(usage);
  expect(String(ok.mock.calls[0]![0])).toBe('https://api.test/api/usage');
  expect(new Headers(ok.mock.calls[0]![1]?.headers).get('authorization')).toBe('Bearer tok');
  await expect(make(reply({}, { status: 429 })).getStatus()).rejects.toThrow(/limit/);
  await expect(make(reply({ wrong: true })).getStatus()).rejects.toThrow(/up to date/);
  const settings = reply({ settings: {}, version: 'v2', history: [], available: ['summary'] });
  const next = { enabled: false, disabledFeatures: [], profile: null, lookups: [], reviewInstructions: '' };
  expect((await make(settings).saveProjectSettings('p1', next, 'v1')).version).toBe('v2');
  expect(String(settings.mock.calls[0]![0])).toBe('https://api.test/api/settings?project=p1');
  expect(settings.mock.calls[0]![1]?.method).toBe('PUT');
  expect(JSON.parse(String(settings.mock.calls[0]![1]?.body))).toEqual({ settings: next, version: 'v1' });
  await expect(make(reply({}, { status: 503 })).saveProjectSettings('p1', next, 'v1')).rejects.toThrow(/Reload/);
  await expect(make(reply({}, { status: 409 })).getOrganizationSettings()).rejects.toThrow(/Someone else/);
  await expect(make(async () => { throw new TypeError('x'); }).getStatus()).rejects.toThrow(/reach/);
});
