// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { createAdminClient, type AdminClient } from '../src/adminClient';
import { showSettingsPage } from '../src/settingsPage';

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });

const usage = { days: 30, outcomes: [{ feature: 'improve', shown: 9, accepted: 4, edited: 2 }], rows: [
  { feature: 'summary', deployment: 'm', requests: 3, inputTokens: 1200, outputTokens: 90, estimatedCost: 0.0123 },
  { feature: 'summary', deployment: '<b>x</b>', requests: 1, inputTokens: 5, outputTokens: 5, estimatedCost: null },
] };
const status = (ok: boolean) => ({ organization: 'our-org', models: [{ deployment: 'm', features: ['summary'], ok }] });
const client = (overrides: Partial<AdminClient> = {}): AdminClient => ({ getStatus: async () => status(true), getUsage: async () => usage, ...overrides });
const clickTest = () => root.querySelector('button')!.click();
const message = () => root.querySelector('[role=status]')!.textContent;

test('shows usage, and does not call a model until asked', async () => {
  const getStatus = vi.fn(async () => status(true));
  await showSettingsPage(root, 'https://api.test', client({ getStatus }));
  expect(root.textContent).toContain('0.0123');
  expect(root.textContent).toContain('No price set');
  expect([...root.querySelectorAll('tr')].at(-1)!.textContent).toBe('improve9423');
  expect(root.querySelector('b')).toBeNull();
  expect(getStatus).not.toHaveBeenCalled();
});

test('tests the connection', async () => {
  await showSettingsPage(root, 'https://api.test', client());
  clickTest();
  await vi.waitFor(() => expect(message()).toBe('Everything works.'));
  expect(root.textContent).toContain('our-org');
});

test('says when a model does not respond', async () => {
  await showSettingsPage(root, 'https://api.test', client({ getStatus: async () => status(false) }));
  clickTest();
  await vi.waitFor(() => expect(message()).toMatch(/deployment name/));
});

test('shows errors in place', async () => {
  const fail = async () => { throw new Error('Not today.'); };
  await showSettingsPage(root, 'https://api.test', client({ getStatus: fail, getUsage: fail }));
  expect(root.textContent).toContain('Not today.');
  clickTest();
  await vi.waitFor(() => expect(message()).toBe('Not today.'));
  expect(root.querySelector('button')!.disabled).toBe(false);
});

test('says when there is no usage yet', async () => {
  await showSettingsPage(root, 'https://api.test', client({ getUsage: async () => ({ days: 30, rows: [], outcomes: [] }) }));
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
  await expect(make(async () => { throw new TypeError('x'); }).getStatus()).rejects.toThrow(/reach/);
});
