// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import type { StreamEvent } from '@assist/shared';
import { htmlToText } from '../src/htmlToText';
import { createPanel } from '../src/panel';

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="root"></div>'; root = document.getElementById('root')!; });
const button = () => root.querySelector('button')!;
const output = () => root.querySelector('[data-output]')!;
const status = () => root.querySelector('[role=status]')!;

test('shows streamed text as text, never as HTML', async () => {
  createPanel(root, async function* (): AsyncGenerator<StreamEvent> {
    yield { type: 'delta', text: '<img src=x onerror=alert(1)>' };
    yield { type: 'done', usage: { inputTokens: 12, outputTokens: 3 }, truncated: false };
  });
  button().click();
  await vi.waitFor(() => expect(status().textContent).toContain('12'));
  expect(output().textContent).toBe('<img src=x onerror=alert(1)>');
  expect(root.querySelector('img')).toBeNull();
  expect(button().disabled).toBe(false);
});

test('shows the error and allows another try', async () => {
  createPanel(root, async function* (): AsyncGenerator<StreamEvent> { throw new Error('Could not reach it.'); });
  button().click();
  await vi.waitFor(() => expect(status().textContent).toBe('Could not reach it.'));
  expect(button().disabled).toBe(false);
});

test('says when the summary was cut off', async () => {
  createPanel(root, async function* (): AsyncGenerator<StreamEvent> { yield { type: 'done', usage: null, truncated: true }; });
  button().click();
  await vi.waitFor(() => expect(status().textContent).toMatch(/cut off/i));
});

test('drops a running summary when another work item opens', async () => {
  let release = () => {};
  let signal: AbortSignal | undefined;
  const panel = createPanel(root, async function* (s): AsyncGenerator<StreamEvent> {
    signal = s;
    await new Promise<void>((r) => { release = r; });
    yield { type: 'delta', text: 'old work item' };
  });
  button().click();
  panel.reset();
  release();
  await new Promise((r) => setTimeout(r, 10));
  expect(signal?.aborted).toBe(true);
  expect(output().textContent).toBe('');
  expect(button().disabled).toBe(false);
});

test('turns a description into readable text', () => {
  expect(htmlToText('<div>First&nbsp;line</div><ul><li>One</li><li>Two</li></ul>A<br>B<script>bad()</script>')).toBe('First line\nOne\nTwo\nA\nB');
  expect(htmlToText('')).toBe('');
});
