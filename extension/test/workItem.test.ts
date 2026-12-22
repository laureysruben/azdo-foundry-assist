// @vitest-environment jsdom
import { expect, test, vi } from 'vitest';
import { readWorkItem, type WorkItemForm } from '../src/workItem';

const TITLE = 'System.Title';
const DESCRIPTION = 'System.Description';
const REPRO = 'Microsoft.VSTS.TCM.ReproSteps';

/** Like a strict form: asking for a field this work item type lacks is an error. */
function form(values: Record<string, unknown>) {
  const getFieldValues = vi.fn(async (names: string[]) => {
    names.forEach((n) => { if (!(n in values)) throw new Error(`Unknown field ${n}`); });
    return Object.fromEntries(names.map((n) => [n, values[n]]));
  });
  const getFields = async () => Object.keys(values).map((referenceName) => ({ referenceName }));
  return { form: { getFields, getFieldValues } as unknown as WorkItemForm, getFieldValues };
}

test('reads a work item type without repro steps', async () => {
  const f = form({ [TITLE]: 'Story', [DESCRIPTION]: '<div>As a user</div>' });
  expect(await readWorkItem(f.form)).toEqual({ title: 'Story', description: 'As a user' });
  expect(f.getFieldValues).toHaveBeenCalledWith(expect.any(Array), { returnOriginalValue: false });
});

test('uses the repro steps of a bug without a description', async () => {
  expect(await readWorkItem(form({ [TITLE]: 'Bug', [REPRO]: '<ol><li>Open</li><li>Crash</li></ol>' }).form))
    .toEqual({ title: 'Bug', description: 'Repro steps:\nOpen\nCrash' });
});

test('combines the description and repro steps', async () => {
  expect((await readWorkItem(form({ [TITLE]: 'Bug', [DESCRIPTION]: 'Context', [REPRO]: 'Open' }).form)).description)
    .toBe('Context\n\nRepro steps:\nOpen');
});

test('handles empty fields', async () => {
  expect(await readWorkItem(form({ [TITLE]: undefined, [DESCRIPTION]: null, [REPRO]: '' }).form)).toEqual({ title: '', description: '' });
});
