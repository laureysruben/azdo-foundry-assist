import type { AssistReply, Feedback, Usage, WorkItemFeature } from '@assist/shared';
import { el, messageOf } from './dom';
import { VIEWS, type Actions } from './views';
import type { OpenWorkItem } from './workItem';

const BUTTONS: Readonly<Record<WorkItemFeature, string>> = {
  summary: 'Summarize',
  improve: 'Improve',
  criteria: 'Acceptance criteria',
  children: 'Child items',
  tests: 'Test cases',
  gaps: 'Find gaps',
};

interface PanelOptions {
  readonly readItem: () => Promise<OpenWorkItem>;
  readonly ask: <F extends WorkItemFeature>(feature: F, item: OpenWorkItem, signal: AbortSignal) => Promise<AssistReply<F>>;
  readonly actions: Actions;
}
export interface Panel {
  /** Clears the panel and drops a running request, for when another work item opens. */
  reset(): void;
}

export function createPanel(root: HTMLElement, { readItem, ask, actions }: PanelOptions): Panel {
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
      const { result, usage } = await ask(feature, item, signal);
      // Suggestions only count as shown once they are on screen.
      const waiting: Feedback[] = [];
      let track: Actions['track'] = (feedback) => { waiting.push(feedback); };
      const view = await VIEWS[feature](result, item, { ...lockedActions, track: (feedback) => track(feedback) });
      if (signal.aborted) return;
      output.replaceChildren(...view);
      track = actions.track;
      waiting.forEach((feedback) => actions.track(feedback));
      status.textContent = describeUsage(usage);
    } catch (error) {
      if (!signal.aborted) status.textContent = messageOf(error);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  const buttons = (Object.keys(BUTTONS) as WorkItemFeature[]).map((feature) => {
    const button = el('button', { type: 'button' }, BUTTONS[feature]);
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
  root.replaceChildren(el('div', { className: 'toolbar' }, ...buttons), status, output);

  return {
    reset() {
      current?.abort();
      output.replaceChildren();
      status.textContent = '';
      setBusy(false);
    },
  };
}

function describeUsage(usage: Usage | null): string {
  const tokens = usage ? ` Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out.` : '';
  return `AI-generated. Check before relying on it.${tokens}`;
}
