import type { IWorkItemFormService } from 'azure-devops-extension-api/WorkItemTracking';
import { TEXT_FIELDS, type TextField, type WorkItemText } from '@assist/shared';
import { htmlToText } from './htmlToText';
import { escapeHtml, listToHtml, textToHtml } from './textToHtml';

const FIELD_NAMES: Readonly<Record<TextField, string>> = {
  title: 'System.Title',
  description: 'System.Description',
  reproSteps: 'Microsoft.VSTS.TCM.ReproSteps',
  acceptanceCriteria: 'Microsoft.VSTS.Common.AcceptanceCriteria',
};
const TYPE = 'System.WorkItemType';
const PROJECT = 'System.TeamProject';
const AREA = 'System.AreaPath';
const ITERATION = 'System.IterationPath';

// Fields hold HTML or Markdown. Only tags that the HTML editor writes count, because Markdown can hold text like List<String>.
const EDITOR_TAG = /<\/?(div|p|br|span|ul|ol|li|b|strong|i|em|u|s|h[1-6]|table|tbody|tr|td|img|a|pre|code|blockquote|font)(\s[^<>]*)?\/?>/i;
const MARKDOWN_CODE = /```[\s\S]*?```|`[^`\n]*`/g;
// Stricter, for text that stays unescaped: only what Markdown surely shows as code.
const CERTAIN_CODE = /^```[^`\n]*\n[\s\S]*?\n```$|(?<![\\`])`[^`\n]+`(?!`)/gm;
// Anything beyond plain paragraphs and simple lists is lost when a field is replaced.
const RICH_HTML = /<(?!\/?(div|p|br|span|ul|li)\b)[a-z]|<[^>]+\bstyle=[^>]*(color|background|font-weight|font-style|text-decoration)|<li\b[^>]*>(?:(?!<\/li>)[\s\S])*<ul\b/i;
const RICH_MARKDOWN = /`|\*\*|__|!\[|\]\(|<[a-z]|^\s*(\||#|>|\d+[.)]\s)|^( {4}|\t| +[-*] )/im;

export type WorkItemForm = Pick<IWorkItemFormService, 'getId' | 'getFields' | 'getFieldValues' | 'setFieldValues'>;

export interface OpenWorkItem {
  /** 0 while the work item has never been saved. */
  readonly id: number;
  readonly project: string;
  readonly areaPath: string;
  readonly iterationPath: string;
  readonly text: WorkItemText;
  /** Values as Azure DevOps stores them. A field the work item type does not have is missing. */
  readonly stored: Partial<Readonly<Record<TextField, string>>>;
}

export interface FieldChange {
  readonly field: TextField;
  readonly text: string;
}

/** The project of the open work item. A board can show items from other projects than its own. */
export async function readProject(form: Pick<WorkItemForm, 'getFieldValues'>): Promise<string> {
  const values = await form.getFieldValues([PROJECT], { returnOriginalValue: false });
  return String(values[PROJECT] ?? '');
}

/** Reads the open work item, including unsaved edits. */
export async function readWorkItem(form: WorkItemForm): Promise<OpenWorkItem> {
  // Not every work item type has every field, so only ask for the ones that exist.
  const available = new Set((await form.getFields()).map((field) => field.referenceName));
  const wanted = [...Object.values(FIELD_NAMES), TYPE, PROJECT, AREA, ITERATION].filter((name) => available.has(name));
  const [id, values] = await Promise.all([form.getId(), form.getFieldValues(wanted, { returnOriginalValue: false })]);
  const valueOf = (name: string) => String(values[name] ?? '');
  const stored = Object.fromEntries(
    TEXT_FIELDS.filter((field) => available.has(FIELD_NAMES[field])).map((field) => [field, valueOf(FIELD_NAMES[field])]),
  ) as OpenWorkItem['stored'];
  return {
    id,
    project: valueOf(PROJECT),
    areaPath: valueOf(AREA),
    iterationPath: valueOf(ITERATION),
    stored,
    text: {
      type: valueOf(TYPE),
      title: stored.title ?? '',
      description: toText(stored.description),
      reproSteps: toText(stored.reproSteps),
      acceptanceCriteria: toText(stored.acceptanceCriteria),
    },
  };
}

/** True when replacing the field with plain text would lose formatting, images or links. */
export function hasRichContent(item: OpenWorkItem, field: TextField): boolean {
  const stored = item.stored[field] ?? '';
  if (field === 'title') return false;
  return (isMarkdown(stored) ? RICH_MARKDOWN : RICH_HTML).test(stored);
}

/** Puts new texts in the open form. The user still has to save the work item. */
export async function changeFields(form: WorkItemForm, item: OpenWorkItem, changes: readonly FieldChange[]): Promise<void> {
  await setFields(form, item, changes.map(({ field, text }) => [field, format(item, field, text)]));
}

/** Adds criteria below the existing ones, or below the description for types without that field. */
export async function addCriteria(form: WorkItemForm, item: OpenWorkItem, criteria: readonly string[]): Promise<void> {
  const field = item.stored.acceptanceCriteria === undefined ? 'description' : 'acceptanceCriteria';
  const existing = item.stored[field] ?? '';
  const added = isMarkdown(existing) ? `\n\n${criteria.map((line) => `- ${escapeMarkdown(line, existing)}`).join('\n')}` : listToHtml(criteria);
  await setFields(form, item, [[field, existing + added]]);
}

async function setFields(form: WorkItemForm, item: OpenWorkItem, values: readonly (readonly [TextField, string])[]): Promise<void> {
  const current = await readWorkItem(form);
  const changed = current.id !== item.id || values.some(([field]) => current.stored[field] !== item.stored[field]);
  if (changed) throw new Error('This work item changed in the meantime. Run the assistant again.');
  const results = await form.setFieldValues(Object.fromEntries(values.map(([field, value]) => [FIELD_NAMES[field], value])));
  if (Object.values(results).includes(false)) throw new Error('Azure DevOps did not accept every change. Check the fields before saving.');
}

const isMarkdown = (stored: string): boolean => stored.trim() !== '' && !EDITOR_TAG.test(stored.replace(MARKDOWN_CODE, ''));

// Markdown is sent as it is: reading it as HTML would drop text such as <tenant-id>.
const toText = (stored = ''): string => (isMarkdown(stored) ? stored : htmlToText(stored));

/** Loading an image tells its server that someone looked, and what is in the address. So only images that were already there stay, exactly as they were. */
function dropNewImages(text: string, existing: string): string {
  return text.replace(/!\[/g, (start, offset: number) => {
    const image = /^!\[[^[\]]*\]\([^\s()]+(?: =\d*x\d*)?\)/.exec(text.slice(offset))?.[0];
    return image && existing.includes(image) ? start : '!\\[';
  });
}

/** What looks like code here can still be live text for the viewer, so a new tag with attributes gets escaped there too. */
const escapeNewTags = (code: string, existing: string): string =>
  code.replace(/<(?=[a-z][\w:-]*[\s/][^]*=)/gi, (start, offset: number) => {
    const tag = /^<[^>]*>/.exec(code.slice(offset))?.[0];
    return tag && existing.includes(tag) ? start : '&lt;';
  });

/** Code spans show their text literally, so escaping there would become visible. */
function escapeMarkdown(text: string, existing: string): string {
  const safe = dropNewImages(text, existing);
  const codes = safe.match(CERTAIN_CODE) ?? [];
  return safe.split(CERTAIN_CODE).map((part, index) => escapeHtml(part) + escapeNewTags(codes[index] ?? '', existing)).join('');
}

function format(item: OpenWorkItem, field: TextField, text: string): string {
  if (field === 'title') return text.replace(/\s+/g, ' ').trim();
  return isMarkdown(item.stored[field] ?? '') ? escapeMarkdown(text, item.stored[field] ?? '') : textToHtml(text);
}
