import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { linkedFolder, MAX_LOOKUP_LENGTH, type Lookup } from '@assist/shared';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createExclusions } from '@assist/shared/files';
import { createLookups, type RunLookup } from '../src/lookups';
import { describeFolders, describeLinked, findRepositories, type Repository } from '../src/repositories';
import { parseRules } from '@assist/shared/files';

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

/** A name that Git could read as an instruction. Windows allows no colon in a name. */
const ODD = process.platform === 'win32' ? '(top)odd.txt' : ':(top)odd.txt';
const web = join(root, 's', 'web');
const isExcluded = createExclusions(parseRules('{"exclude":["private","g\u00e9heim"]}'));
const API = { id: '1', name: 'API' };
const BILLING = { id: '2', name: 'Finance/billing' };
let repositories: readonly Repository[];
let run: RunLookup;
const headOf = (directory: string) => git(directory, 'rev-parse', 'HEAD').toString().trim();
const lookup = (request: Partial<Lookup>) => run({ tool: 'list', repository: '', path: '', query: '', startLine: 0, endLine: 0, ...request });

beforeAll(async () => {
  createRepository(web, {
    'src/orders.ts': 'export function total(a) {\n  return a;\n}\n', 'src/café.ts': "total('x');\n", 'src/deep/er/est/file.ts': 'x', [ODD]: 'odd total(',
    '.env': 'total(SECRET)', 'private/plan.md': 'total(SECRET)', 'dist/bundle.js': `rare ${'z'.repeat(1_000)}\n`.repeat(6_000), 'zz/last.ts': 'rare', 'géheim/a.txt': 'total(SECRET)', 'logo.bin': Buffer.from('total(\0'), 'long.txt': Array.from({ length: 1_000 }, (_, i) => `row ${i + 1} ${'y'.repeat(400)}`).join('\n'),
  }, () => { if (process.platform !== 'win32') symlinkSync('/etc/hosts', join(web, 'link')); });
  for (const folder of ['left-over', linkedFolder('unlinked')]) createRepository(join(root, 's', folder), { 'a.txt': 'Total(SECRET)' });
  createRepository(join(root, 's', linkedFolder(BILLING.id)), { 'README.md': '# Billing\n\n![logo](x)\nSends invoices.\n', 'src/deep/a.cs': 'Total(2);' });
  createRepository(join(root, 's', 'api'), { 'client.cs': 'Total(1);', 'hidden/a.txt': 'Total(SECRET)', '.foundry-review.json': '{"exclude":["hidden"]}' });
  mkdirSync(join(root, 's', 'not-a-repository'));
  writeFileSync(join(web, 'uncommitted.ts'), 'total(');
  repositories = await findRepositories({ sourcesDirectory: join(root, 's'), repositoryName: 'Web' }, isExcluded, headOf(web), [API, BILLING, { id: '3', name: 'gone' }]);
  run = createLookups(repositories);
});
test('finds code that a pull request marks as binary', async () => {
  const directory = join(root, 'hidden');
  createRepository(directory, { '.gitattributes': '*.ts binary', 'a.ts': 'total(1)' });
  const [repository] = await findRepositories({ sourcesDirectory: directory, repositoryName: 'web' }, isExcluded, headOf(directory), []);
  expect(await createLookups([repository!])({ tool: 'search', repository: '', path: '', query: 'total(', startLine: 0, endLine: 0 })).toBe('a.ts:1: total(1)');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('finding repositories', () => {
  test('puts the repository of the pull request first', () => expect(repositories.map(({ name }) => name)).toEqual(['web', 'API', 'Finance/billing']));
  test('says in short what a linked repository holds', async () => {
    expect(await describeLinked(repositories[2]!)).toBe('Sends invoices.\n. (1)\nsrc (1)');
    expect(await lookup({ tool: 'search', repository: 'finance/BILLING', query: 'Total(' })).toBe('src/deep/a.cs:1: Total(2);');
    expect(await lookup({ tool: 'search', repository: 'left-over', query: 'Total(' })).toContain('Unknown repository');
  });
  test('finds a single checkout', async () => {
    const found = await findRepositories({ sourcesDirectory: web, repositoryName: 'Web shop' }, isExcluded, headOf(web), []);
    expect(found.map(({ name }) => name)).toEqual(['Web shop']);
  });
  test.each([['an empty setting', ''], ['a missing folder', join(root, 'none')], ['a folder without this repository', join(root, 's', 'not-a-repository')]])('finds nothing in %s', async (_name, sourcesDirectory) => {
    expect(await findRepositories({ sourcesDirectory, repositoryName: 'web' }, isExcluded, headOf(web), [])).toEqual([]);
  });
  test('accepts a merge of the pull request, but not code of another run', async () => {
    const directory = join(root, 'merge');
    createRepository(directory, { 'a.txt': '1' });
    git(directory, 'commit', '-q', '--allow-empty', '-m', 'parent commit');
    const parent = headOf(directory);
    const [tree] = git(directory, 'rev-parse', 'HEAD^{tree}').toString().split('\n');
    const merge = git(directory, 'commit-tree', tree!, '-p', `${parent}~1`, '-p', parent, '-m', `x\n\nparent ${'1'.repeat(40)}`).toString().trim();
    git(directory, 'reset', '-q', '--hard', merge);
    const find = (commit: string) => findRepositories({ sourcesDirectory: directory, repositoryName: 'web' }, isExcluded, commit, []);
    expect(await find(parent)).toHaveLength(1);
    expect(await find('1'.repeat(40))).toEqual([]);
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

  test('searches exact text in commits only, without secrets or binary data', async () => {
    const found = await lookup({ tool: 'search', query: 'total(' });
    expect(found.split('\n').sort()).toEqual([`${ODD}:1: odd total(`, 'logo.bin:1: (a line with binary data)', 'src/café.ts:1: total(\'x\');', 'src/orders.ts:1: export function total(a) {']);
    expect(await lookup({ tool: 'search', query: 'total(', path: 'src/orders.ts' })).toBe('src/orders.ts:1: export function total(a) {');
    expect(await lookup({ tool: 'search', query: '--open-files-in-pager=touch x' })).toBe('No matches.');
    expect(await lookup({ tool: 'search', query: ' ' })).toMatch(/Give/);
    expect((await lookup({ tool: 'search', query: 'row' })).split('\n').at(-1)).toBe('and 940 more matches');
  });

  test('finds a match behind a large excluded file', async () => {
    expect(await lookup({ tool: 'search', query: 'rare' })).toBe('zz/last.ts:1: rare');
  });

  test.skipIf(process.platform === 'win32')('does not show a file with a line break in its name', async () => {
    const directory = join(root, 'odd');
    createRepository(directory, { 'keys/x\ny.pem': 'pemsecret' });
    const [odd] = await findRepositories({ sourcesDirectory: directory, repositoryName: 'odd' }, isExcluded, headOf(directory), []);
    expect(await createLookups([odd!])({ tool: 'search', repository: '', path: '', query: 'pemsecret', startLine: 0, endLine: 0 })).toBe('No matches.');
  });

  test('reads part of a file with line numbers', async () => {
    expect(await lookup({ tool: 'read', path: 'src/orders.ts', startLine: 2, endLine: 3 })).toBe('Lines 2 to 3 of 4:\n2   return a;\n3 }');
    expect(await lookup({ tool: 'read', path: 'src/orders.ts', startLine: 90, endLine: 95 })).toBe('This file has 4 lines.');
    expect(await lookup({ tool: 'read', path: 'logo.bin' })).toMatch(/binary/);
    const long = await lookup({ tool: 'read', path: 'long.txt' });
    expect(long).toHaveLength(MAX_LOOKUP_LENGTH);
    expect(long).toMatch(/cut off/);
  });

  test.each(['.env', '/.ENV', './private/plan.md', 'private', 'ge\u0301heim/a.txt', 'g\u00e9heim/a.txt', 'src\\..\\.env', '../../../etc/hosts', '/etc/hosts'])('does not open %s', async (path) => {
    for (const tool of ['read', 'list', 'search'] as const) expect(await lookup({ tool, path, query: 'total(' })).toMatch(/excluded|not valid|does not exist|Nothing found|No matches/);
  });

  test.skipIf(process.platform === 'win32')('does not follow links out of the repository', async () => {
    expect(await lookup({ tool: 'read', path: 'link' })).toBe('Lines 1 to 1 of 1:\n1 /etc/hosts');
  });

  test('uses the rules of another repository for that repository', async () => {
    expect(await lookup({ tool: 'search', repository: 'API', query: 'Total(' })).toBe('client.cs:1: Total(1);');
    expect(await lookup({ repository: 'other' })).toBe('Unknown repository. Choose one of: web, API, Finance/billing');
  });
});
