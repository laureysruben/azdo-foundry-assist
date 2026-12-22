import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MAX_LOOKUP_LENGTH, type Lookup } from '@assist/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createExclusions } from '../src/exclusions';
import { createLookups, type RunLookup } from '../src/lookups';
import { describeFolders, findRepositories, type Repository } from '../src/repositories';
import { parseRules } from '../src/rules';

// Uses real Git repositories, because the details of its output matter.
const root = mkdtempSync(join(tmpdir(), 'assist-'));
const git = (directory: string, ...parameters: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...parameters], { cwd: directory });
function createRepository(directory: string, files: Record<string, string | Buffer>, prepare = () => {}) {
  mkdirSync(directory, { recursive: true });
  git(directory, 'init', '-q');
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  }
  prepare();
  git(directory, 'add', '-A', '-f');
  git(directory, 'commit', '-q', '-m', 'first');
}

const web = join(root, 's', 'web');
const isExcluded = createExclusions(parseRules('{"exclude":["private"]}'));
let repositories: readonly Repository[];
let run: RunLookup;
const lookup = (request: Partial<Lookup>) => run({ tool: 'list', repository: '', path: '', query: '', startLine: 0, endLine: 0, ...request });

beforeAll(async () => {
  createRepository(web, {
    'src/orders.ts': 'export function total(a) {\n  return a;\n}\n', 'src/café.ts': "total('x');\n", 'src/deep/er/est/file.ts': 'x', ':(top)odd.txt': 'odd total(',
    '.env': 'total(SECRET)', 'private/plan.md': 'total(SECRET)', 'logo.bin': Buffer.from('total(\0'), 'long.txt': Array.from({ length: 1_000 }, (_, i) => `row ${i + 1} ${'y'.repeat(400)}`).join('\n'),
  }, () => { if (process.platform !== 'win32') symlinkSync('/etc/hosts', join(web, 'link')); });
  createRepository(join(root, 's', 'api'), { 'client.cs': 'Total(1);', 'hidden/a.txt': 'Total(SECRET)', '.foundry-review.json': '{"exclude":["hidden"]}' });
  mkdirSync(join(root, 's', 'not-a-repository'));
  writeFileSync(join(web, 'uncommitted.ts'), 'total(');
  repositories = await findRepositories({ sourcesDirectory: join(root, 's'), repositoryName: 'Web' }, isExcluded);
  run = createLookups(repositories);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('finding repositories', () => {
  test('puts the repository of the pull request first', () => expect(repositories.map(({ name }) => name)).toEqual(['web', 'api']));
  test('finds a single checkout', async () => {
    const found = await findRepositories({ sourcesDirectory: web, repositoryName: 'Web shop' }, isExcluded);
    expect(found.map(({ name }) => name)).toEqual(['Web shop']);
  });
  test.each([['an empty setting', ''], ['a missing folder', join(root, 'none')], ['a folder without this repository', join(root, 's', 'not-a-repository')]])('finds nothing in %s', async (_name, sourcesDirectory) => {
    expect(await findRepositories({ sourcesDirectory, repositoryName: 'web' }, isExcluded)).toEqual([]);
  });
  test('describes the folders without excluded ones', async () => {
    const folders = await describeFolders(repositories[0]!);
    expect(folders).toContain('src (2)');
    expect(folders).toContain('src/deep/er (1)');
    expect(folders).not.toContain('private');
  });
});

describe('lookups', () => {
  test('lists a folder', async () => {
    expect((await lookup({ path: '/src/' })).split('\n')).toEqual(['src/café.ts', 'src/deep/', 'src/orders.ts']);
    expect(await lookup({})).not.toMatch(/\.env|private|uncommitted/);
    expect(await lookup({ path: 'nowhere' })).toMatch(/Nothing/);
  });

  test('searches exact text in commits only, without secrets or binary files', async () => {
    const found = await lookup({ tool: 'search', query: 'total(' });
    expect(found.split('\n').sort()).toEqual([':(top)odd.txt:1: odd total(', 'src/café.ts:1: total(\'x\');', 'src/orders.ts:1: export function total(a) {']);
    expect(await lookup({ tool: 'search', query: 'total(', path: 'src/orders.ts' })).toBe('src/orders.ts:1: export function total(a) {');
    expect(await lookup({ tool: 'search', query: '--open-files-in-pager=touch x' })).toBe('No matches.');
    expect(await lookup({ tool: 'search', query: ' ' })).toMatch(/Give/);
    expect((await lookup({ tool: 'search', query: 'row' })).split('\n').at(-1)).toBe('and 940 more matches');
  });

  test('reads part of a file with line numbers', async () => {
    expect(await lookup({ tool: 'read', path: 'src/orders.ts', startLine: 2, endLine: 3 })).toBe('Lines 2 to 3 of 4:\n2   return a;\n3 }');
    expect(await lookup({ tool: 'read', path: 'src/orders.ts', startLine: 90, endLine: 95 })).toBe('This file has 4 lines.');
    expect(await lookup({ tool: 'read', path: 'logo.bin' })).toMatch(/binary/);
    const long = await lookup({ tool: 'read', path: 'long.txt' });
    expect(long).toHaveLength(MAX_LOOKUP_LENGTH);
    expect(long).toMatch(/cut off/);
  });

  test.each(['.env', '/.ENV', './private/plan.md', 'private', 'src\\..\\.env', '../../../etc/hosts', '/etc/hosts'])('does not open %s', async (path) => {
    for (const tool of ['read', 'list', 'search'] as const) expect(await lookup({ tool, path, query: 'total(' })).toMatch(/excluded|not valid|does not exist|Nothing found|No matches/);
  });

  test.skipIf(process.platform === 'win32')('does not follow links out of the repository', async () => {
    expect(await lookup({ tool: 'read', path: 'link' })).toBe('Lines 1 to 1 of 1:\n1 /etc/hosts');
  });

  test('uses the rules of another repository for that repository', async () => {
    expect(await lookup({ tool: 'search', repository: 'API', query: 'Total(' })).toBe('client.cs:1: Total(1);');
    expect(await lookup({ repository: 'other' })).toBe('Unknown repository. Choose one of: web, api');
  });
});
