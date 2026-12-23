// @vitest-environment jsdom
import { FEATURES, organizationSettingsSchema, projectSettingsSchema, type OrganizationSettings } from '@assist/shared';
import { beforeEach, expect, test, vi } from 'vitest';
import type { AdminClient } from '../src/adminClient';
import { showOrganizationSettings } from '../src/organizationSettings';
import { showProjectSettings } from '../src/projectSettings';

const [P1, P2, HIDDEN] = ['1', '2', '3'].map((n) => `${n}1111111-1111-4111-8111-111111111111`) as [string, string, string];
const TEAM = { id: P1, descriptor: 'd1', name: '<b>Team</b>', isGroup: true };

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });
const byLabel = <E extends HTMLElement>(label: string) => root.querySelector<E>(`[aria-label="${label}"]`)!;
const checkbox = (text: string) => [...root.querySelectorAll('label')].find((l) => l.textContent!.trim().startsWith(text))!.querySelector('input')!;
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!;
const choose = (select: HTMLSelectElement, value: string) => { select.value = value; select.dispatchEvent(new Event('change')); };

function setup(initial: unknown = {}, directory: Partial<Parameters<typeof showOrganizationSettings>[2]> = {}, followOrganization = vi.fn(async () => undefined)) {
  const reply = (settings: OrganizationSettings, version: string | null) => ({ settings, version, history: [{ at: '2026-12-22T12:00:00Z', by: 'Ann', changes: ['a: 1 → 2'] }], deployments: ['small', 'big'], defaults: { requests: 50, reviews: 100, monthlyTokens: 1_000 } });
  const save = vi.fn(async (settings: OrganizationSettings, _version: string | null) => reply(settings, 'v2'));
  const client = { getOrganizationSettings: async () => reply(organizationSettingsSchema.parse(initial), 'v1'), saveOrganizationSettings: save } as unknown as AdminClient;
  const shown = showOrganizationSettings(root, client, { getRepositories: async () => [], getProjects: async () => [{ id: P1, name: 'One' }, { id: P2, name: 'Two' }], findPeople: async () => [TEAM], ...directory }, { followOrganization });
  return { save, shown, followOrganization };
}

test('saving without changes keeps every setting', async () => {
  const initial = organizationSettingsSchema.parse({
    features: { summary: { enabled: false, access: [TEAM], deployment: 'big' } },
    projects: { enabledByDefault: false, exceptions: { [P1]: true, [HIDDEN]: false } }, dailyLimits: { requests: 9 },
  });
  const { save, shown } = setup(initial);
  await shown;
  expect(root.querySelector('b')).toBeNull();
  expect(root.textContent).toContain('a: 1 → 2');
  button('Save settings').click();
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith(initial, 'v1'));
  await vi.waitFor(() => expect(root.textContent).toContain('Saved.'));
});

test('limits a feature to a group and turns a project off', async () => {
  const { save, shown } = setup();
  await shown;
  choose(byLabel('Who can use Summarize'), 'selected');
  expect(root.textContent).toContain('Nobody yet');
  byLabel<HTMLInputElement>('Find people or groups for Summarize').value = 'team';
  const row = byLabel('Who can use Summarize').parentElement!;
  [...row.querySelectorAll('button')].find((b) => b.textContent === 'Find')!.click();
  await vi.waitFor(() => button('Add <b>Team</b> (group)').click());
  checkbox('Find gaps').checked = false;
  byLabel<HTMLSelectElement>('Model for Improve').value = 'big';
  byLabel<HTMLSelectElement>('Assistant in Two').value = 'off';
  button('Save settings').click();
  await vi.waitFor(() => expect(save).toHaveBeenCalled());
  const [saved] = save.mock.calls[0]!;
  expect(saved.features.summary.access).toEqual([TEAM]);
  expect([saved.features.gaps.enabled, saved.features.improve.deployment]).toEqual([false, 'big']);
  expect(saved.projects.exceptions).toEqual({ [P2]: false });
});

test('removes people, and explains a search without results', async () => {
  const { shown } = setup({ features: { summary: { access: [TEAM] } } }, { findPeople: async () => [] });
  await shown;
  byLabel('Remove <b>Team</b>').click();
  expect(root.textContent).toContain('Nobody yet');
  const row = byLabel('Who can use Summarize').parentElement!;
  const find = [...row.querySelectorAll('button')].find((b) => b.textContent === 'Find')!;
  find.click();
  expect(row.textContent).toContain('at least two');
  byLabel<HTMLInputElement>('Find people or groups for Summarize').value = 'nobody';
  find.click();
  await vi.waitFor(() => expect(row.textContent).toContain('Nobody found'));
});

test('refuses a wrong limit, and keeps the form when saving fails', async () => {
  const { save, shown } = setup();
  await shown;
  const limit = [...root.querySelectorAll('label')].find((l) => l.textContent!.startsWith('Requests per person'))!.querySelector('input')!;
  limit.value = '1.5';
  button('Save settings').click();
  expect(root.textContent).toContain('whole number');
  expect(save).not.toHaveBeenCalled();
  limit.value = '20';
  save.mockRejectedValueOnce(new Error('Someone else changed it.'));
  button('Save settings').click();
  await vi.waitFor(() => expect(root.textContent).toContain('Someone else changed it.'));
  expect([limit.value, button('Save settings').disabled]).toEqual(['20', false]);
});

test('keeps project settings when the projects cannot be loaded', async () => {
  const { save, shown } = setup({ projects: { exceptions: { [P1]: false } } }, { getProjects: async () => { throw new Error('No projects.'); } });
  await shown;
  expect(root.textContent).toContain('No projects.');
  button('Save settings').click();
  await vi.waitFor(() => expect(save.mock.calls[0]![0].projects.exceptions).toEqual({ [P1]: false }));
});

test('a project can turn features off', async () => {
  const reply = { settings: projectSettingsSchema.parse({ disabledFeatures: ['tests'] }), version: 'v1', history: [], available: FEATURES.filter((f) => f !== 'gaps') };
  const saveProjectSettings = vi.fn(async (_project: string, settings: typeof reply.settings) => ({ ...reply, settings }));
  const check = vi.fn(async () => { throw new Error('Nothing was saved.'); }).mockRejectedValueOnce(new Error('Nothing was saved.')).mockResolvedValue(undefined as never);
  const followProject = vi.fn(async () => undefined);
  const draft = vi.fn(async () => '# <b>Shop</b>');
  await showProjectSettings(root, { getProjectSettings: async () => reply, saveProjectSettings }, P1, { getPlaces: async () => [{ id: P2, name: 'Wiki: Shop' }], draft, check }, { followProject });
  expect(checkbox('Find gaps').parentElement!.textContent).toContain('turned off by the organization');
  button('Draft it for me').click();
  await vi.waitFor(() => expect(byLabel<HTMLTextAreaElement>('Draft of the profile').value).toBe('# <b>Shop</b>'));
  const place = [...root.querySelectorAll('select')].at(-1)!;
  place.value = P2;
  button('Save settings').click();
  await vi.waitFor(() => expect(root.querySelector('[role=status]')!.textContent).toContain('Fill in the file'));
  root.querySelector<HTMLInputElement>('input[placeholder]')!.value = 'Product-profile.md';
  byLabel<HTMLTextAreaElement>('Review rules for all repositories').value = ' Use cents. ';
  checkbox('The code').checked = false;
  checkbox('Summarize').checked = false;
  button('Save settings').click();
  await vi.waitFor(() => expect(root.querySelector('[role=status]')!.textContent).toContain('Nothing was saved'));
  expect(saveProjectSettings).not.toHaveBeenCalled();
  button('Save settings').click();
  await vi.waitFor(() => expect(saveProjectSettings).toHaveBeenCalledWith(P1, { enabled: true, disabledFeatures: ['summary', 'tests'], profile: { repositoryId: P2, path: '/Product-profile.md' }, lookups: ['workItems', 'wiki'], reviewInstructions: 'Use cents.' }, 'v1'));
  await vi.waitFor(() => expect(followProject).toHaveBeenCalledWith(P1, true));
});

test('says why someone cannot see the project settings', async () => {
  await showProjectSettings(root, { getProjectSettings: async () => { throw new Error('Only administrators.'); }, saveProjectSettings: vi.fn() }, P1, { getPlaces: async () => [], draft: vi.fn(), check: vi.fn() }, { followProject: vi.fn() });
  expect(root.textContent).toContain('Only administrators.');
  expect(root.querySelector('button')).toBeNull();
});

test('shows or hides the assistant after saving, and says when that fails', async () => {
  const { shown, followOrganization } = setup({}, {}, vi.fn(async () => { throw new Error('No access'); }));
  await shown;
  byLabel<HTMLSelectElement>('Assistant in Two').value = 'off';
  button('Save settings').click();
  await vi.waitFor(() => expect(followOrganization).toHaveBeenCalledWith({ enabledByDefault: true, exceptions: { [P2]: false } }, [P1, P2]));
  await vi.waitFor(() => expect(root.textContent).toMatch(/Saved\..*No access/s));
});

test('says that projects can be missing when their list did not load', async () => {
  const { shown, followOrganization } = setup({ projects: { exceptions: { [P1]: false } } }, { getProjects: async () => { throw new Error('Offline.'); } });
  await shown;
  button('Save settings').click();
  await vi.waitFor(() => expect(root.textContent).toMatch(/Saved\..*Reload the page.*list of projects/s));
  expect(followOrganization).toHaveBeenCalledWith({ enabledByDefault: true, exceptions: { [P1]: false } }, []);
});

test('a project says when the assistant could not be hidden', async () => {
  const reply = { settings: projectSettingsSchema.parse({}), version: 'v1', history: [], available: [...FEATURES] };
  await showProjectSettings(root, { getProjectSettings: async () => reply, saveProjectSettings: async () => reply }, P1, { getPlaces: async () => [], draft: vi.fn(), check: vi.fn() }, { followProject: async () => { throw new Error('No access'); } });
  button('Save settings').click();
  await vi.waitFor(() => expect(root.textContent).toMatch(/Saved\..*No access/s));
});

test('says when an older backend did not keep the review rules', async () => {
  const reply = { settings: projectSettingsSchema.parse({}), version: 'v1', history: [], available: [...FEATURES] };
  await showProjectSettings(root, { getProjectSettings: async () => reply, saveProjectSettings: async () => reply }, P1, { getPlaces: async () => [], draft: vi.fn(), check: vi.fn() }, { followProject: vi.fn() });
  const rules = byLabel<HTMLTextAreaElement>('Review rules for all repositories');
  rules.value = 'Use cents.';
  button('Save settings').click();
  await vi.waitFor(() => expect(root.textContent).toContain('The review rules were not saved'));
  expect(rules.isConnected && rules.value).toBe('Use cents.');
});

test('does not show or hide anything when saving fails', async () => {
  const { save, shown, followOrganization } = setup();
  save.mockRejectedValueOnce(new Error('Not saved.'));
  await shown;
  button('Save settings').click();
  await vi.waitFor(() => expect(root.textContent).toContain('Not saved.'));
  expect(followOrganization).not.toHaveBeenCalled();
});
