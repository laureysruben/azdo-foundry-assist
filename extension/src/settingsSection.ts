import type { History } from '@assist/shared';
import { el, messageOf, table } from './dom';

interface Loaded<T> {
  readonly settings: T;
  readonly version: string | null;
  readonly history: History;
}
interface Form<T> {
  readonly elements: readonly HTMLElement[];
  readonly read: () => T;
}
interface SectionOptions<T, R extends Loaded<T>> {
  readonly load: () => Promise<R>;
  readonly save: (settings: T, version: string | null) => Promise<R>;
  /** Runs after saving. When it fails, the settings are still saved. */
  readonly afterSave?: (settings: T) => Promise<void>;
  /** Builds the form, and returns how to read the settings from it. Reading throws when a value is not valid. */
  readonly build: (reply: R) => Form<T> | Promise<Form<T>>;
}

/** A form with a save button and the latest changes. Shows why when the settings cannot be loaded. */
export async function showSettingsSection<T, R extends Loaded<T>>(root: HTMLElement, { load, save, afterSave, build }: SectionOptions<T, R>): Promise<void> {
  const show = async (reply: R, message = '') => {
    const { elements, read } = await build(reply);
    const button = el('button', { type: 'button' }, 'Save settings');
    const status = el('p', { role: 'status' }, message);
    const form = el('fieldset', {}, ...elements);
    button.addEventListener('click', async () => {
      try {
        const settings = read();
        button.disabled = form.disabled = true;
        status.textContent = 'Saving…';
        const saved = await save(settings, reply.version);
        const problem = await afterSave?.(settings).then(() => '', (error: unknown) => `\nThe assistant could not be shown or hidden everywhere, so it can be visible where it is off, or missing where it is on. Reload the page and save again. ${messageOf(error)}`);
        await show(saved, `Saved. It applies from the next request.${problem ?? ''}`);
      } catch (error) {
        status.textContent = messageOf(error);
        button.disabled = form.disabled = false;
      }
    });
    root.replaceChildren(form, button, status, ...describeHistory(reply.history));
  };
  root.replaceChildren(el('p', {}, 'Loading…'));
  try {
    await show(await load());
  } catch (error) {
    root.replaceChildren(el('p', {}, messageOf(error)));
  }
}

export function describeHistory(history: History): HTMLElement[] {
  if (history.length === 0) return [];
  const rows = history.map(({ at, by, changes }) => [new Date(at).toLocaleString(), by, changes.join('\n')]);
  return [el('h2', {}, 'Latest changes'), table(['When', 'Who', 'What'], rows)];
}
