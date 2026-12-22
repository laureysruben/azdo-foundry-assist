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
const HTML_TAG = /<\/?[a-z][^>]*>/i;
const RICH_CONTENT = /<(img|table|a|pre|code|video)\b|!\[|\]\(/i;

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
      description: htmlToText(stored.description ?? ''),
      reproSteps: htmlToText(stored.reproSteps ?? ''),
      acceptanceCriteria: htmlToText(stored.acceptanceCriteria ?? ''),
    },
  };
}

/** True when replacing the field with plain text would lose images, links, tables or code. */
export const hasRichContent = (item: OpenWorkItem, field: TextField): boolean => RICH_CONTENT.test(item.stored[field] ?? '');

/** Puts new texts in the open form. The user still has to save the work item. */
export async function changeFields(form: WorkItemForm, item: OpenWorkItem, changes: readonly FieldChange[]): Promise<void> {
  await setFields(form, item, changes.map(({ field, text }) => [field, format(item, field, text)]));
}

/** Adds criteria below the existing ones, or below the description for types without that field. */
export async function addCriteria(form: WorkItemForm, item: OpenWorkItem, criteria: readonly string[]): Promise<void> {
  const field = item.stored.acceptanceCriteria === undefined ? 'description' : 'acceptanceCriteria';
  const existing = item.stored[field] ?? '';
  const added = isMarkdown(existing) ? `\n\n${criteria.map((line) => `- ${escapeHtml(line)}`).join('\n')}` : listToHtml(criteria);
  await setFields(form, item, [[field, existing + added]]);
}

async function setFields(form: WorkItemForm, item: OpenWorkItem, values: readonly (readonly [TextField, string])[]): Promise<void> {
  const current = await readWorkItem(form);
  const changed = current.id !== item.id || values.some(([field]) => current.stored[field] !== item.stored[field]);
  if (changed) throw new Error('This work item changed in the meantime. Run the assistant again.');
  const results = await form.setFieldValues(Object.fromEntries(values.map(([field, value]) => [FIELD_NAMES[field], value])));
  if (Object.values(results).includes(false)) throw new Error('Azure DevOps did not accept every change. Check the fields before saving.');
}

// Fields can hold HTML or Markdown. Text without a single tag is Markdown, as the HTML editor always adds tags.
const isMarkdown = (stored: string): boolean => stored.trim() !== '' && !HTML_TAG.test(stored);

function format(item: OpenWorkItem, field: TextField, text: string): string {
  if (field === 'title') return text.replace(/\s+/g, ' ').trim();
  return isMarkdown(item.stored[field] ?? '') ? escapeHtml(text) : textToHtml(text);
}
