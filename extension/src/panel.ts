import { WORK_ITEM_FEATURES, type AssistReply, type Feature, type Feedback, type Source, type Usage, type WorkItemFeature } from '@assist/shared';
import { el, messageOf } from './dom';
import { FEATURE_NAMES } from './featureNames';
import { VIEWS, type Actions } from './views';
import type { OpenWorkItem } from './workItem';

interface PanelOptions {
  /** The features this person can use for the open work item. */
  readonly getFeatures: () => Promise<readonly Feature[]>;
  readonly readItem: () => Promise<OpenWorkItem>;
  readonly ask: <F extends WorkItemFeature>(feature: F, item: OpenWorkItem, signal: AbortSignal) => Promise<AssistReply<F>>;
  readonly actions: Actions;
}
export interface Panel {
  /** Prepares the panel for the work item that just opened. */
  load(): Promise<void>;
  /** Clears the panel and drops a running request, for when another work item opens. */
  reset(): void;
}

export function createPanel(root: HTMLElement, { getFeatures, readItem, ask, actions }: PanelOptions): Panel {
  const status = el('p', { role: 'status' });
  const output = el('div', { className: 'output' });
  let current: AbortController | null = null;

  const run = async <F extends WorkItemFeature>(feature: F) => {
    current?.abort();
    const { signal } = (current = new AbortController());
    setBusy(true);
    output.replaceChildren();
    status.textContent = 'Working…';
    try {
      const item = await readItem();
      const { result, usage, sources, problems } = await ask(feature, item, signal);
      // Suggestions only count as shown once they are on screen.
      const waiting: Feedback[] = [];
      let track: Actions['track'] = (feedback) => { waiting.push(feedback); };
      const view = await VIEWS[feature](result, item, { ...lockedActions, track: (feedback) => track(feedback) });
      if (signal.aborted) return;
      output.replaceChildren(...view, ...showSources(sources), ...problems.map((problem) => el('p', { className: 'hint' }, problem)));
      track = actions.track;
      waiting.forEach((feedback) => actions.track(feedback));
      status.textContent = describeUsage(usage);
    } catch (error) {
      if (!signal.aborted) status.textContent = messageOf(error);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const buttons = WORK_ITEM_FEATURES.map((feature) => {
    const button = el('button', { type: 'button' }, FEATURE_NAMES[feature]);
    button.addEventListener('click', () => void run(feature));
    return button;
  });
  const setBusy = (busy: boolean) => buttons.forEach((button) => { button.disabled = busy; });
  // A new request would clear the list while items are still being created, and offer the same ones again.
  const locked = <A extends unknown[], R>(action: (...parameters: A) => Promise<R>) => async (...parameters: A): Promise<R> => {
    setBusy(true);
    try {
      return await action(...parameters);
    } finally {
      setBusy(false);
    }
  };
  const lockedActions: Actions = {
    ...actions,
    changeFields: locked(actions.changeFields),
    addCriteria: locked(actions.addCriteria),
    createChild: locked(actions.createChild),
    createTestCase: locked(actions.createTestCase),
  };
  const toolbar = el('div', { className: 'toolbar' }, ...buttons);
  root.replaceChildren(toolbar, status, output);

  let opened = 0;
  const reset = () => {
    opened += 1;
    current?.abort();
    output.replaceChildren();
    status.textContent = '';
    setBusy(false);
  };
  const load = async () => {
    reset();
    const mine = opened;
    toolbar.hidden = true;
    // When the answer does not come, show every button: the backend checks each request, and says what is wrong.
    const features = await getFeatures().catch(() => WORK_ITEM_FEATURES);
    if (mine !== opened) return;
    buttons.forEach((button, index) => { button.hidden = !features.includes(WORK_ITEM_FEATURES[index]!); });
    toolbar.hidden = false;
    if (buttons.every((button) => button.hidden)) status.textContent = 'The assistant is turned off here or not available to you.';
  };
  return { load, reset };
}

function showSources(sources: readonly Source[]): HTMLElement[] {
  if (sources.length === 0) return [];
  const links = sources.map(({ title, url }) => el('li', {}, el('a', { href: url, target: '_blank', rel: 'noopener' }, title)));
  return [el('h3', {}, 'Based on'), el('ul', {}, ...links)];
}

function describeUsage(usage: Usage | null): string {
  const tokens = usage ? ` Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out.` : '';
  return `AI-generated. Check before relying on it.${tokens}`;
}
