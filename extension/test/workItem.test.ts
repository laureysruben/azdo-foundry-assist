// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { textToHtml } from '../src/textToHtml';
import { addCriteria, changeFields, hasRichContent, readWorkItem, type WorkItemForm } from '../src/workItem';

const TITLE = 'System.Title';
const DESCRIPTION = 'System.Description';
const REPRO = 'Microsoft.VSTS.TCM.ReproSteps';
const CRITERIA = 'Microsoft.VSTS.Common.AcceptanceCriteria';

/** Like a strict form: asking for a field this work item type lacks is an error. */
function fakeForm(values: Record<string, unknown>, accepts = true) {
  const form = {
    getId: async () => 7,
    getFields: async () => Object.keys(values).map((referenceName) => ({ referenceName })),
    getFieldValues: vi.fn(async (names: string[]) => {
      names.forEach((n) => { if (!(n in values)) throw new Error(`Unknown field ${n}`); });
      return Object.fromEntries(names.map((n) => [n, values[n]]));
    }),
    setFieldValues: async (changes: Record<string, unknown>) => {
      Object.assign(values, changes);
      return Object.fromEntries(Object.keys(changes).map((n) => [n, accepts]));
    },
  };
  return { form: form as unknown as WorkItemForm, values, getFieldValues: form.getFieldValues };
}

test('reads each text separately, including unsaved edits', async () => {
  const { form, getFieldValues } = fakeForm({ [TITLE]: 'Bug', [REPRO]: '<ol><li>Open</li><li>Crash</li></ol>', 'System.WorkItemType': 'Bug', 'System.TeamProject': 'P' });
  const item = await readWorkItem(form);
  expect(item).toMatchObject({ id: 7, project: 'P', text: { type: 'Bug', title: 'Bug', description: '', reproSteps: 'Open\nCrash', acceptanceCriteria: '' } });
  expect(item.stored).not.toHaveProperty('description');
  expect(getFieldValues).toHaveBeenCalledWith(expect.any(Array), { returnOriginalValue: false });
});

test('handles empty fields', async () => {
  const { form } = fakeForm({ [TITLE]: undefined, [DESCRIPTION]: null });
  expect((await readWorkItem(form)).text).toMatchObject({ title: '', description: '' });
});

test('writes escaped HTML, and titles as one line', async () => {
  const { form, values } = fakeForm({ [TITLE]: 'Old', [DESCRIPTION]: '<div>Old</div>' });
  await changeFields(form, await readWorkItem(form), [{ field: 'title', text: 'New\n title' }, { field: 'description', text: 'Intro <img onerror=x>\n- one\n- two\nEnd' }]);
  expect(values[TITLE]).toBe('New title');
  expect(values[DESCRIPTION]).toBe('<div>Intro &lt;img onerror=x&gt;</div><ul><li>one</li><li>two</li></ul><div>End</div>');
});

test('keeps Markdown fields as Markdown', async () => {
  const { form, values } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: 'Old\n- a', [CRITERIA]: '- first' });
  await changeFields(form, await readWorkItem(form), [{ field: 'description', text: 'New\n- b' }]);
  await addCriteria(form, await readWorkItem(form), ['second']);
  expect(values[DESCRIPTION]).toBe('New\n- b');
  expect(values[CRITERIA]).toBe('- first\n\n- second');
});

test('refuses to overwrite edits made in the meantime', async () => {
  const { form, values } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: 'Old' });
  const item = await readWorkItem(form);
  values[DESCRIPTION] = 'My own edit';
  await expect(changeFields(form, item, [{ field: 'description', text: 'New' }])).rejects.toThrow(/changed/);
  expect(values[DESCRIPTION]).toBe('My own edit');
});

test('refuses to change another work item', async () => {
  const { form } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: '' });
  const item = { ...(await readWorkItem(form)), id: 8 };
  await expect(addCriteria(form, item, ['x'])).rejects.toThrow(/changed/);
});

test('adds criteria below existing ones, or to the description', async () => {
  const story = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: '', [CRITERIA]: '<div>Old</div>' });
  await addCriteria(story.form, await readWorkItem(story.form), ['a < b']);
  expect(story.values[CRITERIA]).toBe('<div>Old</div><ul><li>a &lt; b</li></ul>');
  const task = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: '<div>Text</div>' });
  await addCriteria(task.form, await readWorkItem(task.form), ['x']);
  expect(task.values[DESCRIPTION]).toBe('<div>Text</div><ul><li>x</li></ul>');
});

test('says when Azure DevOps rejects a value', async () => {
  const { form } = fakeForm({ [TITLE]: 'T' }, false);
  await expect(changeFields(form, await readWorkItem(form), [{ field: 'title', text: 'N' }])).rejects.toThrow(/did not accept/);
});

test('keeps text in angle brackets and indentation in Markdown fields', async () => {
  const markdown = 'Run `az login --tenant <tenant-id>` then return List<String>\n```\n  <div>x</div>\n```';
  const { form, values } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: markdown, [CRITERIA]: markdown });
  const item = await readWorkItem(form);
  expect(item.text.description).toBe(markdown);
  await addCriteria(form, item, ['Use `<id>`, not <b>']);
  expect(values[CRITERIA]).toBe(`${markdown}\n\n- Use \`<id>\`, not &lt;b&gt;`);
});

test.each(['\\`<img src=//x>\\`', 'see ```\n\n<img src=//x>\n\n```', '``<img src=//x>`', '<img src=//x>'])('escapes HTML that only looks like code: %j', async (text) => {
  const { form, values } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: 'Old' });
  await changeFields(form, await readWorkItem(form), [{ field: 'description', text }]);
  expect(values[DESCRIPTION]).not.toContain('<img');
});

test.each([
  ['<img src=x>', true], ['<div><a href=x>l</a></div>', true], ['<ol><li>Open</li></ol>', true], ['<div><b>x</b></div>', true], ['<div><span style="color:red">x</span></div>', true],
  ['<ul><li>a<ul><li>b</li></ul></li></ul>', true], ['![shot](x)', true], ['```\ncode\n```', true], ['| a | b |', true], ['# Head', true], ['1. one', true], ['- a\n  - b', true],
  ['<div>text <span>x</span></div><ul><li>a</li><li>b</li></ul>', false], ['Plain\n- a\n- b', false], ['', false],
])('replacing %j loses formatting: %s', async (html, rich) => {
  const { form } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: html });
  expect(hasRichContent(await readWorkItem(form), 'description')).toBe(rich);
});

test('converts empty text to nothing', () => expect(textToHtml('\n')).toBe(''));

describe('images in Markdown suggestions', () => {
  const old = 'See [doc](https://wiki/x) and ![a](https://host/i.png?a=1&b=2) ![b](https://host/i(1).png) `<img src="old">`';
  const suggest = async (text: string) => {
    const { form, values } = fakeForm({ [TITLE]: 'T', [DESCRIPTION]: old });
    await changeFields(form, await readWorkItem(form), [{ field: 'description', text }]);
    return String(values[DESCRIPTION]);
  };

  test('stay when they were there', async () => {
    expect(await suggest('New ![a](https://host/i.png?a=1&b=2) `<img src="old">`')).toBe('New ![a](https://host/i.png?a=1&amp;b=2) `<img src="old">`');
  });
  test.each([
    ['a new address', '![ ](https://evil.test/?d=1)'],
    ['an address in the description of another image', '![ [ ](https://wiki/x) ](https://evil.test/?d=1)'],
    ['a longer address with brackets', '![b](https://host/i(1).png?d=1)'],
    ['a reference', '![a][b]\n\n[b]: https://evil.test/'],
    ['code that is not closed', 'a `foo\n`![x](https://evil.test/)`'],
    ['two kinds of code blocks', '~~~\n```\n~~~\n![x](https://evil.test/)\n```'],
  ])('are blocked with %s', async (_name, text) => {
    expect(await suggest(text)).not.toContain('![');
  });
  test('are blocked as HTML in something that looks like code', async () => {
    expect(await suggest('a `foo\n`<img alt=">" src="https://evil.test/">` `<id>`')).toBe('a `foo\n`&lt;img alt=">" src="https://evil.test/">` `<id>`');
  });
});
