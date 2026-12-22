import { expect, test, vi } from 'vitest';

const execFile = vi.hoisted(() => vi.fn((_program: string, _parameters: string[], _options: { cwd: string }, done: (error: null, output: Buffer) => void) => done(null, Buffer.from(''))));
vi.mock('node:child_process', () => ({ execFile }));
import { createGit } from '../src/git';

test('never starts Git in the repository, because Windows would run a git.exe from it', async () => {
  await createGit('/agent/s')('rev-parse', 'HEAD');
  const [program, parameters, { cwd }] = execFile.mock.calls[0]!;
  expect([program, ...parameters.slice(0, 2)]).toEqual(['git', '-C', '/agent/s']);
  expect(cwd).not.toContain('/agent');
});
