import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { AskReview } from '../../task/src/backend';
import { createGit } from '../../task/src/git';
import { openRepository } from '../../task/src/repositories';
import { reviewPullRequest } from '../../task/src/review';
import { createLocalPullRequest } from '../src/localPullRequest';

const directory = mkdtempSync(join(tmpdir(), 'assist-local-'));
const git = (...parameters: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...parameters], { cwd: directory });
const write = (path: string, text: string) => writeFileSync(join(directory, path), text);
const old = 'same line one\nsame line two\nsame line three\nsame line four\n';

beforeAll(() => {
  git('init', '-q', '-b', 'main');
  write('a.ts', 'one\n'); write('old.ts', old); write('gone.ts', 'x'); mkdirSync(join(directory, 'docs')); write('docs/a b.md', 'x');
  git('add', '-A'); git('commit', '-q', '-m', 'first');
  git('switch', '-q', '-c', 'feature');
  write('a.ts', 'one\ntwo\n'); write('new file.ts', 'n\n'); renameSync(join(directory, 'old.ts'), join(directory, 'moved.ts')); write('moved.ts', `${old}five\n`); rmSync(join(directory, 'gone.ts'));
  git('add', '-A'); git('commit', '-q', '-m', 'Add two\n\nBecause.');
  git('switch', '-q', 'main');
  write('later.ts', 'x'); git('add', '-A'); git('commit', '-q', '-m', 'later');
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

test('reviews two commits of a local clone without posting anything', async () => {
  const local = createGit(directory);
  const { client, posted } = await createLocalPullRequest(local, 'main', 'feature');
  const details = await client.getDetails();
  expect(details).toMatchObject({ title: 'Add two', description: 'Because.' });
  const changes = await client.getChanges(1);
  expect(changes.map(({ path, originalPath, isNew }) => [path, originalPath, isNew])).toEqual([['/a.ts', '/a.ts', false], ['/moved.ts', '/old.ts', false], ['/new file.ts', '/new file.ts', true]]);
  expect(await client.listFiles('/docs', details.targetCommit)).toEqual(['/docs/a b.md']);
  expect(await client.listFiles('/none', details.targetCommit)).toEqual([]);
  const comment = { path: '/a.ts', line: 2, severity: 'low', message: 'Hm', evidence: [] };
  const answers = { investigate: { summary: 'S', comments: [comment], criteria: [], outdated: [], requests: [] }, finish: null, verify: { verdicts: [{ finding: 0, correct: true, reason: '' }] } };
  const ask = (async (mode: keyof typeof answers) => ({ result: answers[mode], usage: null })) as unknown as AskReview;
  await reviewPullRequest({ client, ask, getPlan: async () => ({ mode: 'request', linked: [], instructions: '' }), isRequested: true, log: () => undefined, findRepositories: async (isExcluded) => [await openRepository('r', directory, isExcluded, details.sourceCommit)] });
  expect(posted.map(({ place }) => place)).toEqual(['/a.ts:2', 'summary']);
  expect(posted[1]!.text).not.toContain('did not check out');
});

test('explains an unknown commit', async () => {
  await expect(createLocalPullRequest(createGit(directory), 'main', 'nowhere')).rejects.toThrow(/Check the commits/);
});
