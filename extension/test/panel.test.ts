// @vitest-environment jsdom
import { WORK_ITEM_FEATURES, type AssistResult, type Feature, type WorkItemFeature } from '@assist/shared';
import { beforeEach, expect, test, vi } from 'vitest';
import { createPanel } from '../src/panel';
import type { Actions } from '../src/views';
import type { OpenWorkItem } from '../src/workItem';

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });

const item: OpenWorkItem = {
  id: 7, project: 'P', areaPath: 'P', iterationPath: 'P', stored: { title: 'Old', description: '<img src=x>Text' },
  text: { type: 'User Story', title: 'Old', description: 'Text', reproSteps: '', acceptanceCriteria: '' },
};
const actions = () => ({
  track: vi.fn<Actions['track']>(),
  changeFields: vi.fn<Actions['changeFields']>(async () => undefined),
  addCriteria: vi.fn<Actions['addCriteria']>(async () => undefined),
  getChildTypes: vi.fn<Actions['getChildTypes']>(async () => ({ names: ['Task', 'Bug'], suggested: 'Task' })),
  createChild: vi.fn<Actions['createChild']>(async () => ({ id: 1, url: 'https://x/1' })),
  createTestCase: vi.fn<Actions['createTestCase']>(async () => ({ id: 2, url: 'https://x/2' })),
});
const button = (name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === name)!;
const statuses = () => [...root.querySelectorAll('[role=status]')].map((e) => e.textContent);
const boxes = () => [...root.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];

async function open<F extends WorkItemFeature>(name: string, result: AssistResult<F>, acts = actions()) {
  createPanel(root, { getFeatures: async () => WORK_ITEM_FEATURES, readItem: async () => item, ask: async () => ({ result, usage: { inputTokens: 5, outputTokens: 2 }, sources: [{ label: '#12', title: '#12 <b>Parent</b>', url: 'https://dev.azure.com/o/p/_workitems/edit/12' }], problems: ['Code could not be searched (403).'] }) as never, actions: acts });
  button(name).click();
  await vi.waitFor(() => expect(statuses()[0]).toContain('5 in, 2 out'));
  return acts;
}

test('shows a summary as text, and leaves out empty parts', async () => {
  await open<'summary'>('Summarize', { summary: '<b>Hi</b>', decisions: [], openQuestions: ['Why?'], actionItems: [] });
  expect(root.querySelector('b')).toBeNull();
  expect([...root.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(['Open questions', 'Based on']);
  expect(root.querySelector('a')!.textContent).toBe('#12 <b>Parent</b>');
});

test('puts only selected and edited improvements in the form', async () => {
  const acts = await open<'improve'>('Improve', { changes: [
    { field: 'title', text: 'New', reason: 'Clearer', source: '' },
    { field: 'description', text: 'New text', reason: 'Clearer', source: '#12' },
    { field: 'reproSteps', text: 'invented', reason: 'x', source: '' },
    { field: 'title', text: 'Duplicate', reason: 'x', source: '' },
  ] });
  expect(boxes().map((b) => b.checked)).toEqual([true, false]); // the description has an image
  expect(root.textContent).toContain('removes its formatting');
  expect(root.textContent).toContain('New facts come from: #12');
  root.querySelector('textarea')!.value = 'Edited';
  button('Put selected in the form').click();
  await vi.waitFor(() => expect(statuses()[1]).toMatch(/save the work item/));
  expect(acts.changeFields).toHaveBeenCalledExactlyOnceWith(item, [{ field: 'title', text: 'Edited' }]);
  expect(button('Put selected in the form').disabled).toBe(true);
  expect(acts.track.mock.calls).toEqual([[{ feature: 'improve', shown: 2 }], [{ feature: 'improve', accepted: 0, edited: 1 }]]);
});

test('adds the selected criteria', async () => {
  const acts = await open<'criteria'>('Acceptance criteria', { criteria: ['a', 'b'] });
  boxes()[0]!.checked = false;
  button('Add selected to the form').click();
  await vi.waitFor(() => expect(acts.addCriteria).toHaveBeenCalledWith(item, ['b']));
});

test('a retry after a failure never creates the same item twice', async () => {
  const child = (title: string) => ({ title, description: 'd', acceptanceCriteria: ['c'] });
  const acts = actions();
  acts.createChild.mockResolvedValueOnce({ id: 11, url: 'https://x/11' }).mockRejectedValueOnce(new Error('Network down'));
  await open<'children'>('Child items', { items: [child('A'), child('B')] }, acts);
  root.querySelector('select')!.value = 'Bug';
  button('Create selected').click();
  await vi.waitFor(() => expect(statuses()[1]).toBe('Network down'));
  expect(root.querySelector('a')!.textContent).toBe('#11');
  button('Create selected').click();
  await vi.waitFor(() => expect(statuses()[1]).toMatch(/^Created 1/));
  expect(button('Create selected').disabled).toBe(true);
  expect(acts.track.mock.calls.slice(1)).toEqual([[{ feature: 'children', accepted: 1, edited: 0 }], [{ feature: 'children', accepted: 1, edited: 0 }]]);
  expect(acts.createChild.mock.calls.map(([, type, c]) => [type, c.title])).toEqual([['Bug', 'A'], ['Bug', 'B'], ['Bug', 'B']]);
});

test('does not count suggestions that nobody saw, or typing during creation as an edit', async () => {
  const items = [{ title: 'A', description: '', acceptanceCriteria: [] }];
  const unseen = actions();
  let types = () => {};
  unseen.getChildTypes.mockImplementationOnce(() => new Promise((resolve) => { types = () => resolve({ names: ['Task'], suggested: 'Task' }); }));
  const panel = createPanel(root, { getFeatures: async () => WORK_ITEM_FEATURES, readItem: async () => item, ask: async () => ({ result: { items }, usage: null, sources: [], problems: [] }) as never, actions: unseen });
  button('Child items').click();
  await vi.waitFor(() => expect(unseen.getChildTypes).toHaveBeenCalled());
  panel.reset();
  types();
  await new Promise((r) => setTimeout(r, 5));
  expect(unseen.track).not.toHaveBeenCalled();

  const acts = actions();
  acts.createChild.mockImplementationOnce(async () => { root.querySelector<HTMLInputElement>('input[type=text]')!.value = 'typed later'; return { id: 1, url: 'https://x/1' }; });
  await open<'children'>('Child items', { items }, acts);
  button('Create selected').click();
  await vi.waitFor(() => expect(acts.track).toHaveBeenLastCalledWith({ feature: 'children', accepted: 1, edited: 0 }));
});

test('blocks new requests while items are being created', async () => {
  const acts = actions();
  let finish = () => {};
  acts.createChild.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ id: 1, url: 'https://x/1' }); }));
  await open<'children'>('Child items', { items: [{ title: 'A', description: '', acceptanceCriteria: [] }] }, acts);
  button('Create selected').click();
  expect(button('Child items').disabled).toBe(true);
  finish();
  await vi.waitFor(() => expect(button('Child items').disabled).toBe(false));
});

test('creates test cases, and asks for a selection first', async () => {
  const acts = await open<'tests'>('Test cases', { testCases: [{ title: 'TC', steps: [{ action: 'Do', expected: 'Done' }] }] });
  boxes()[0]!.checked = false;
  button('Create selected test cases').click();
  expect(statuses()[1]).toBe('Select at least one.');
  boxes()[0]!.checked = true;
  button('Create selected test cases').click();
  await vi.waitFor(() => expect(acts.createTestCase).toHaveBeenCalledTimes(1));
});

test.each([
  ['Find gaps', { missingDependencies: [], edgeCases: [], openQuestions: [] }, 'No gaps found.'],
  ['Improve', { changes: [] }, 'No improvements needed.'],
  ['Acceptance criteria', { criteria: [] }, 'No criteria to add.'],
  ['Child items', { items: [] }, 'No child items suggested.'],
  ['Test cases', { testCases: [] }, 'No test cases suggested.'],
])('%s says when there is nothing', async (name, result, message) => {
  await open(name, result as never);
  expect(root.textContent).toContain(message);
});

test('shows errors and can be used again', async () => {
  createPanel(root, { getFeatures: async () => WORK_ITEM_FEATURES, readItem: async () => { throw new Error('No form'); }, ask: vi.fn(), actions: actions() });
  button('Summarize').click();
  await vi.waitFor(() => expect(statuses()[0]).toBe('No form'));
  expect(button('Summarize').disabled).toBe(false);
});

test('drops an answer that arrives after another work item opened', async () => {
  let answer = (_: unknown) => {};
  const ask = () => new Promise<never>((resolve) => { answer = resolve as never; });
  const panel = createPanel(root, { getFeatures: async () => WORK_ITEM_FEATURES, readItem: async () => item, ask, actions: actions() });
  button('Summarize').click();
  await vi.waitFor(() => expect(statuses()[0]).toBe('Working…'));
  await Promise.resolve();
  panel.reset();
  answer({ result: { summary: 'STALE', decisions: [], openQuestions: [], actionItems: [] }, usage: null, sources: [], problems: [] });
  await new Promise((r) => setTimeout(r, 5));
  expect(root.textContent).not.toContain('STALE');
  expect(button('Summarize').disabled).toBe(false);
});

const visible = () => [...root.querySelectorAll('.toolbar button')].filter((b) => !(b as HTMLElement).hidden).map((b) => b.textContent);
const load = async (getFeatures: () => Promise<readonly Feature[]>) => {
  const panel = createPanel(root, { getFeatures, readItem: async () => item, ask: vi.fn(), actions: actions() });
  await panel.load();
  return panel;
};

test('shows only the features this person can use', async () => {
  await load(async () => ['summary', 'gaps', 'review']);
  expect(visible()).toEqual(['Summarize', 'Find gaps']);
  expect(root.querySelector<HTMLElement>('.toolbar')!.hidden).toBe(false);
});

test('says when nothing is available', async () => {
  await load(async () => []);
  expect(visible()).toEqual([]);
  expect(statuses()[0]).toMatch(/turned off/);
});

test('shows every button when access is unknown, because the backend decides', async () => {
  await load(async () => { throw new Error('offline'); });
  expect(visible()).toHaveLength(WORK_ITEM_FEATURES.length);
});

test('ignores the access of the previous work item', async () => {
  let first = (_: readonly Feature[]) => {};
  const getFeatures = vi.fn<() => Promise<readonly Feature[]>>()
    .mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }))
    .mockResolvedValueOnce(['gaps']);
  const panel = createPanel(root, { getFeatures, readItem: async () => item, ask: vi.fn(), actions: actions() });
  const loading = panel.load();
  await panel.load();
  first(['summary']);
  await loading;
  expect(visible()).toEqual(['Find gaps']);
});
