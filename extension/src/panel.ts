import type { StreamEvent } from '@assist/shared';

type Summarize = (signal: AbortSignal) => AsyncIterable<StreamEvent>;
type DoneEvent = Extract<StreamEvent, { type: 'done' }>;

export interface Panel {
  /** Clears the panel and stops a running summary, for when another work item opens. */
  reset(): void;
}

export function createPanel(root: HTMLElement, summarize: Summarize): Panel {
  const button = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Summarize' });
  const output = document.createElement('p');
  output.dataset.output = '';
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  root.replaceChildren(button, output, status);

  let current: AbortController | null = null;

  const show = (text: string, message: string, busy: boolean) => {
    output.textContent = text;
    status.textContent = message;
    button.disabled = busy;
  };

  const run = async () => {
    const abort = new AbortController();
    current = abort;
    let text = '';
    show(text, 'Summarizing…', true);
    try {
      for await (const event of summarize(abort.signal)) {
        if (abort.signal.aborted) return;
        if (event.type === 'delta') {
          text += event.text;
          show(text, 'Summarizing…', true);
        } else if (event.type === 'done') {
          show(text, describeResult(event), false);
        }
      }
    } catch (error) {
      if (!abort.signal.aborted) show(text, error instanceof Error ? error.message : 'Something went wrong.', false);
    }
  };

  button.addEventListener('click', () => void run());

  return {
    reset() {
      current?.abort();
      show('', '', false);
    },
  };
}

function describeResult({ usage, truncated }: DoneEvent): string {
  const notes = [
    'AI-generated. Check before relying on it.',
    ...(truncated ? ['The summary was cut off.'] : []),
    ...(usage ? [`Tokens: ${usage.inputTokens} in, ${usage.outputTokens} out.`] : []),
  ];
  return notes.join(' ');
}
