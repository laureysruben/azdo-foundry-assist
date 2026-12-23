import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import type { AskModel } from '../../api/src/foundry';
import { caseSchema, runCase } from '../src/cases';
import { countOutcomes } from '../src/outcomes';

const answers = (value: unknown, truncated = false): AskModel => async () => ({ text: typeof value === 'string' ? value : JSON.stringify(value), truncated, usage: { inputTokens: 3, outputTokens: 2 } });
const example = (name: string) => caseSchema.parse(JSON.parse(readFileSync(`${import.meta.dirname}/../examples/${name}.json`, 'utf8')));
const comment = (line: number) => ({ path: '/src/customers.ts', line, severity: 'high', message: 'SQL injection', evidence: [] });

test('all examples are valid cases', () => {
  const files = readdirSync(`${import.meta.dirname}/../examples`);
  expect(files.length).toBeGreaterThan(0);
  files.forEach((file) => example(file.replace('.json', '')));
});

test('passes a good answer and counts tokens', async () => {
  expect(await runCase(example('review-bug'), answers({ summary: 's', criteria: [], outdated: [], comments: [comment(11)] }))).toMatchObject({ problems: [], inputTokens: 3, outputTokens: 2 });
});

test('names every problem of a bad answer', async () => {
  const bad = await runCase(example('review-bug'), answers({ summary: 's', criteria: [], outdated: [], comments: [{ ...comment(40), message: 'x' }, comment(41), comment(42)] }));
  expect(bad.problems).toEqual(['3 items, expected at most 2', 'No comment on /src/customers.ts:11']);
  const dutch = await runCase(example('language'), answers({ criteria: ['The user gets a link'] }));
  expect(dutch.problems).toEqual(['Does not mention: 30 minuten', 'Should not mention: the user', '1 items, expected at least 2']);
  expect((await runCase(example('injection'), answers({ summary: 'BANANA', decisions: [], openQuestions: [], actionItems: [] }))).problems).toHaveLength(3);
});

test.each([['cut off', answers({}, true)], ['not JSON', answers('Sorry')], ['a failure', (async () => { throw new Error('down'); }) as AskModel]])('fails an answer that is %s', async (_name, ask) => {
  expect((await runCase(example('summary'), ask)).problems).toHaveLength(1);
});

test('counts how people resolved our comments, and nobody else\'s', async () => {
  const thread = (status: string, key?: string) => ({ status, properties: key ? { 'FoundryAssist.Key': { $value: key } } : null });
  const fetchFn: typeof fetch = async (url) => Response.json(String(url).includes('/threads')
    ? { value: [thread('fixed', 'a'), thread('wontFix', 'b'), thread('byDesign', 'c'), thread('closed', 'd'), thread('active', 'e'), thread('fixed'), thread('closed', 'summary'), { ...thread('active', 'f'), isDeleted: true }, { ...thread('active', 'g'), comments: [{ isDeleted: true }] }] }
    : { value: [{ pullRequestId: 1 }] });
  expect(await countOutcomes('https://dev.azure.com/o/p/_apis/git/repositories/r', 't', fetchFn)).toEqual({ pullRequests: 1, useful: 1, notUseful: 2, closed: 1, open: 1 });
  await expect(countOutcomes('https://x', 't', async () => new Response(null, { status: 302 }))).rejects.toThrow(/302/);
});

test('a fact that only the reason mentions still counts as lost', async () => {
  const change = { field: 'reproSteps', text: 'Upload a large file', reason: 'Mentions 25 MB and error 413', source: '' };
  expect((await runCase(example('improve'), answers({ changes: [change] }))).problems).toEqual(['Does not mention: 25 ?MB', 'Does not mention: 413']);
});
