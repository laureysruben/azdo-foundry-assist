import type { AssistResult, Feedback, TextField, WorkItemFeature } from '@assist/shared';
import type { ChildItem, ChildTypes, CreatedItem, TestCase } from './azdoClient';
import { el, messageOf } from './dom';
import { hasRichContent, type FieldChange, type OpenWorkItem } from './workItem';

/** What the views can do outside the panel. */
export interface Actions {
  /** Counts how many suggestions were shown and used. */
  track(feedback: Feedback): void;
  changeFields(item: OpenWorkItem, changes: readonly FieldChange[]): Promise<void>;
  addCriteria(item: OpenWorkItem, criteria: readonly string[]): Promise<void>;
  getChildTypes(item: OpenWorkItem): Promise<ChildTypes>;
  createChild(item: OpenWorkItem, type: string, child: ChildItem): Promise<CreatedItem>;
  createTestCase(item: OpenWorkItem, test: TestCase): Promise<CreatedItem>;
}
type View<F extends WorkItemFeature> = (result: AssistResult<F>, item: OpenWorkItem, actions: Actions) => HTMLElement[] | Promise<HTMLElement[]>;

const FIELD_LABELS: Readonly<Record<TextField, string>> = {
  title: 'Title',
  description: 'Description',
  reproSteps: 'Repro Steps',
  acceptanceCriteria: 'Acceptance Criteria',
};
const IN_FORM = 'Added to the form. Check it, then save the work item.';

export const VIEWS: { readonly [F in WorkItemFeature]: View<F> } = {
  summary: (result) => [
    el('p', {}, result.summary),
    ...section('Decisions', result.decisions),
    ...section('Open questions', result.openQuestions),
    ...section('Action items', result.actionItems),
  ],

  gaps: (result) => {
    const sections = [
      ...section('Missing dependencies', result.missingDependencies),
      ...section('Edge cases', result.edgeCases),
      ...section('Open questions', result.openQuestions),
    ];
    return sections.length > 0 ? sections : [el('p', {}, 'No gaps found.')];
  },

  improve: ({ changes }, item, actions) => {
    const useful = changes.filter(({ field, text }, index) =>
      Boolean(item.text[field]) && text.trim() !== '' && text !== item.text[field] && changes.findIndex((c) => c.field === field) === index);
    if (useful.length === 0) return [el('p', {}, 'No improvements needed.')];
    const rows = useful.map(({ field, text, reason, source }) => {
      const rich = hasRichContent(item, field);
      const input = textBox(`New ${FIELD_LABELS[field]}`, text);
      const row = selectable(FIELD_LABELS[field], !rich, [
        el('p', {}, source ? `${reason} New facts come from: ${source}` : reason),
        ...(rich ? [el('p', { className: 'warning' }, 'Replacing this field removes its formatting, such as images, links, tables, code and numbering.')] : []),
        el('h4', {}, 'Now'),
        el('p', { className: 'before' }, item.text[field]),
        el('h4', {}, 'Suggestion'),
        input,
      ]);
      return { ...row, value: () => ({ field, text: input.value }) };
    });
    return applyOnce(rows, 'Put selected in the form', trackerFor('improve', actions), (values) => actions.changeFields(item, values));
  },

  criteria: ({ criteria }, item, actions) => {
    if (criteria.length === 0) return [el('p', {}, 'No criteria to add.')];
    const rows = criteria.map((text) => {
      const input = textBox('Criterion', text);
      return { ...selectable('Use', true, [input]), value: () => input.value };
    });
    return applyOnce(rows, 'Add selected to the form', trackerFor('criteria', actions), (values) => actions.addCriteria(item, values));
  },

  children: async ({ items }, item, actions) => {
    if (items.length === 0) return [el('p', {}, 'No child items suggested.')];
    const { names, suggested } = await actions.getChildTypes(item);
    const type = el('select', { ariaLabel: 'Type of the new items' }, ...names.map((name) => el('option', { value: name }, name)));
    type.value = suggested;
    const rows = items.map((child) => {
      const title = textLine('Title', child.title);
      const description = textBox('Description', child.description);
      const row = selectable('Create', true, [title, description, ...section('Acceptance criteria', child.acceptanceCriteria)]);
      return { ...row, value: () => ({ ...child, title: title.value, description: description.value }) };
    });
    return [el('label', {}, 'Create as ', type), ...createEach(rows, 'Create selected', trackerFor('children', actions), (child) => actions.createChild(item, type.value, child))];
  },

  tests: ({ testCases }, item, actions) => {
    if (testCases.length === 0) return [el('p', {}, 'No test cases suggested.')];
    const rows = testCases.map((test) => {
      const title = textLine('Title', test.title);
      const steps = el('ol', {}, ...test.steps.map(({ action, expected }) => el('li', {}, expected ? `${action} → ${expected}` : action)));
      return { ...selectable('Create', true, [title, steps]), value: () => ({ ...test, title: title.value }) };
    });
    return createEach(rows, 'Create selected test cases', trackerFor('tests', actions), (test) => actions.createTestCase(item, test));
  },
};

interface Row<T> {
  readonly element: HTMLElement;
  readonly checkbox: HTMLInputElement;
  readonly note: HTMLElement;
  value(): T;
}

function selectable(label: string, checked: boolean, content: readonly HTMLElement[]) {
  const checkbox = el('input', { type: 'checkbox', checked });
  const note = el('span', { className: 'note' });
  const element = el('div', { className: 'row' }, el('label', {}, checkbox, ` ${label}`), note, ...content);
  return { element, checkbox, note };
}

const textLine = (ariaLabel: string, value: string) => el('input', { type: 'text', ariaLabel, value });
const textBox = (ariaLabel: string, value: string) => el('textarea', { ariaLabel, value, rows: Math.min(10, value.split('\n').length + 1) });

function section(heading: string, lines: readonly string[]): HTMLElement[] {
  return lines.length === 0 ? [] : [el('h3', {}, heading), el('ul', {}, ...lines.map((line) => el('li', {}, line)))];
}

type Track = (counts: Omit<Feedback, 'feature'>) => void;
const trackerFor = (feature: WorkItemFeature, actions: Actions): Track => (counts) => actions.track({ feature, ...counts });

/**
 * Counts all rows as shown. Call the returned function just before using rows, as they stay editable
 * meanwhile, and call its result once that worked.
 */
function countSuggestions<T>(rows: readonly Row<T>[], track: Track): (used: readonly Row<T>[]) => () => void {
  const originals = new Map(rows.map((row) => [row, JSON.stringify(row.value())]));
  track({ shown: rows.length });
  return (used) => {
    const edited = used.filter((row) => JSON.stringify(row.value()) !== originals.get(row)).length;
    return () => track({ accepted: used.length - edited, edited });
  };
}

/** One button that hands over all selected rows together. */
function applyOnce<T>(rows: readonly Row<T>[], label: string, track: Track, apply: (values: readonly T[]) => Promise<void>): HTMLElement[] {
  const countUsed = countSuggestions(rows, track);
  return withButton(rows, label, async (selected) => {
    const count = countUsed(selected);
    await apply(selected.map((row) => row.value()));
    count();
    rows.forEach((row) => { row.checkbox.disabled = true; });
    return IN_FORM;
  });
}

/** Creates the selected rows one by one. Created rows are locked, so a retry never creates them twice. */
function createEach<T>(rows: readonly Row<T>[], label: string, track: Track, create: (value: T) => Promise<CreatedItem>): HTMLElement[] {
  const countUsed = countSuggestions(rows, track);
  return withButton(rows, label, async (selected) => {
    for (const row of selected) {
      const count = countUsed([row]);
      const { id, url } = await create(row.value());
      count();
      row.checkbox.disabled = true;
      row.note.replaceChildren(' Created ', el('a', { href: url, target: '_blank', rel: 'noopener' }, `#${id}`));
    }
    return `Created ${selected.length}. Refresh the work item to see the links.`;
  });
}

function withButton<T>(rows: readonly Row<T>[], label: string, run: (selected: readonly Row<T>[]) => Promise<string>): HTMLElement[] {
  const button = el('button', { type: 'button' }, label);
  const status = el('p', { role: 'status' });
  button.addEventListener('click', async () => {
    const selected = rows.filter((row) => row.checkbox.checked && !row.checkbox.disabled);
    if (selected.length === 0) {
      status.textContent = 'Select at least one.';
      return;
    }
    button.disabled = true;
    status.textContent = 'Working…';
    try {
      status.textContent = await run(selected);
    } catch (error) {
      status.textContent = messageOf(error);
    } finally {
      button.disabled = rows.every((row) => row.checkbox.disabled);
    }
  });
  return [...rows.map((row) => row.element), button, status];
}
