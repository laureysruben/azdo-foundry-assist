import type { Lookup, ReviewRequest, ReviewResult } from '@assist/shared';
import { expect, test, vi } from 'vitest';
import type { AskReview } from '../src/backend';
import { investigate } from '../src/investigate';

const review: ReviewRequest = { title: 't', description: '', instructions: '', generalInstructions: '', files: [{ path: '/a', diff: '' }], known: [], earlier: null, context: { repositories: [], conventions: [], workItems: [] } };
const lookup: Lookup = { tool: 'search', repository: '', path: '', query: 'x', startLine: 0, endLine: 0 };
const finding = (message: string) => ({ path: '/a', line: 1, severity: 'high' as const, message, evidence: [] });
const result = (comments: ReviewResult['comments'] = []): ReviewResult => ({ summary: 'S', comments, criteria: [], outdated: [] });
const usage = { inputTokens: 100, outputTokens: 10 };

function model(answers: Partial<Record<'investigate' | 'finish' | 'verify', unknown[]>>) {
  const modes: string[] = [];
  const ask = vi.fn(async (mode: 'investigate' | 'finish' | 'verify', _question: unknown) => {
    modes.push(mode);
    const list = answers[mode] ?? [];
    return { result: list.length > 1 ? list.shift() : list[0], usage };
  });
  return { ask: ask as unknown as AskReview, calls: ask.mock.calls, modes };
}

test('looks things up until the model answers, and shows it the results', async () => {
  const { ask, calls, modes } = model({ investigate: [{ ...result(), requests: [lookup, lookup] }, { ...result(), requests: [] }] });
  const done = await investigate({ ask, review, runLookup: async () => 'found', maxSteps: 5 });
  expect(modes).toEqual(['investigate', 'investigate']);
  expect(calls[1]![1]).toMatchObject({ steps: [{ requests: [lookup, lookup], results: ['found', 'found'] }] });
  expect(done).toMatchObject({ lookups: 2, inputTokens: 200, outputTokens: 20, stoppedEarly: false });
});

test('keeps only findings that the second look confirms', async () => {
  const comments = ['real', 'wrong', 'forgotten'].map(finding);
  const { ask } = model({ finish: [result(comments)], verify: [{ verdicts: [{ finding: 0, correct: true, reason: '' }, { finding: 1, correct: false, reason: '' }, { finding: 9, correct: true, reason: '' }] }] });
  const done = await investigate({ ask, review, runLookup: null, maxSteps: 5 });
  expect(done.result.comments.map(({ message }) => message)).toEqual(['real']);
});

test.each([
  ['the number of rounds', { maxSteps: 2 }, 2],
  ['the time', { maxSteps: 12, now: (() => { let time = 0; return () => (time += 200_000); })() }, 2],
  ['the length of the results', { maxSteps: 12, runLookup: async () => 'x'.repeat(12_000) }, 3],
])('answers with what it knows when it reaches %s', async (_name, options, rounds) => {
  const { ask, modes } = model({ investigate: [{ ...result(), requests: Array(9).fill(lookup) }], finish: [result()] });
  const done = await investigate({ ask, review, runLookup: async () => 'found', ...options });
  expect(modes.filter((mode) => mode === 'investigate').length).toBeLessThanOrEqual(rounds);
  expect(modes.at(-1)).toBe('finish');
  expect(done.stoppedEarly).toBe(true);
});

test('answers directly without code or when lookups are turned off', async () => {
  for (const options of [{ runLookup: null, maxSteps: 5 }, { runLookup: async () => '', maxSteps: 0 }]) {
    const { ask, modes } = model({ finish: [result()] });
    expect((await investigate({ ask, review, ...options })).stoppedEarly).toBe(false);
    expect(modes).toEqual(['finish']);
  }
});
