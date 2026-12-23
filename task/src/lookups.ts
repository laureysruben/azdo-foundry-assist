import { MAX_LOOKUP_LENGTH, type Lookup } from '@assist/shared';
import { readBlob } from './git';
import type { Repository } from './repositories';

const MAX_FILE_BYTES = 1_000_000;
const MAX_LINES = 400;
const MAX_LINE_LENGTH = 300;
const MAX_MATCHES = 60;
const MAX_MATCH_LENGTH = 120; // so that all matches and their count fit in one answer
const MAX_ENTRIES = 300;
const MAX_COMMAND_LENGTH = 20_000;
const NO_MATCHES = 1;
const BINARY_FILE = /\.(?:dll|exe|pdb|so|dylib|lib|a|o|class|jar|zip|gz|7z|nupkg|png|jpe?g|gif|ico|pdf|docx?|xlsx?|pptx?|woff2?|ttf|bin|dat|db)$/i;

export type RunLookup = (lookup: Lookup) => Promise<string>;

/** Looks only in commits, never at files on disk, so links cannot lead outside a repository. Never runs any code from it. */
export function createLookups(repositories: readonly Repository[]): RunLookup {
  return async (lookup) => {
    const wanted = lookup.repository.toLowerCase();
    const repository = wanted === '' ? repositories[0] : repositories.find(({ name }) => name.toLowerCase() === wanted);
    if (!repository) return `Unknown repository. Choose one of: ${repositories.map(({ name }) => name).join(', ')}`;
    const path = cleanPath(lookup.path);
    if (path === null) return 'This path is not valid.';
    if (path !== '' && repository.isExcluded(path)) return 'This path is excluded from reviews.';
    try {
      return shorten(await TOOLS[lookup.tool](repository, path, lookup));
    } catch {
      return 'This lookup failed. Try a smaller one.'; // for example when a search takes too long
    }
  };
}

type Tool = (repository: Repository, path: string, lookup: Lookup) => Promise<string>;
const TOOLS: Readonly<Record<Lookup['tool'], Tool>> = {
  async list({ git, commit, isExcluded }, path) {
    const { code, output } = await git('ls-tree', '-z', commit, ...(path ? ['--', `${path}/`] : []));
    const entries = output.toString('utf8').split('\0').filter(Boolean).flatMap((entry) => {
      const [details = '', name = ''] = entry.split('\t');
      return isExcluded(name) ? [] : [details.includes(' tree ') ? `${name}/` : name];
    });
    if (code !== 0 || entries.length === 0) return 'Nothing found at this path.';
    return withRest(entries, MAX_ENTRIES, 'entries');
  },

  async search({ git, commit, isExcluded }, path, { query }) {
    if (query.trim() === '' || /[\n\0]/.test(query)) return 'Give one line of text to search for.';
    // "-a", because a pull request can mark code as binary in .gitattributes, and so hide it from the search.
    // First only the names, so that excluded files cannot crowd out the rest.
    const inPath = path ? ['--', path] : [];
    const listed = await git('grep', '-l', '-z', '-a', '-F', '-e', query, commit, ...inPath);
    if (listed.code > NO_MATCHES) return 'This search failed.';
    const prefix = `${commit}:`;
    const files = listed.output.toString('utf8').split('\0').filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)).filter((name) => !isExcluded(name) && !name.includes('\n'))
      .sort((a, b) => Number(BINARY_FILE.test(a)) - Number(BINARY_FILE.test(b))); // so that they cannot crowd out code
    if (files.length === 0) return listed.truncated ? 'Too many files match. Search below a path.' : 'No matches.';

    const shown = takeFitting(files);
    const { code, output, truncated } = await git('grep', '-z', '-n', '-a', '-F', '-e', query, commit, '--', ...shown);
    if (code !== 0) return 'This search failed.';
    // Each line is "<commit>:<path>\0<line number>\0<text>".
    const matches = output.toString('utf8').split('\n').flatMap((line) => {
      const [file = '', number, text, ...more] = line.split('\0');
      if (number === undefined || text === undefined) return [];
      return [`${file.slice(prefix.length)}:${number}: ${more.length > 0 ? '(a line with binary data)' : cut(text.trim(), MAX_MATCH_LENGTH)}`];
    });
    if (matches.length === 0) return `Found in these files, but the lines cannot be shown:\n${withRest(files, MAX_MATCHES, 'files')}`;
    const rest = files.length - shown.length;
    return withRest(matches, MAX_MATCHES, truncated ? 'matches or more' : 'matches') + (rest > 0 ? `\nand matches in ${rest} more files` : '');
  },

  async read({ git, commit }, path, { startLine, endLine }) {
    const text = path === '' ? undefined : await readBlob(git, commit, path, MAX_FILE_BYTES);
    if (text === undefined) return 'This file does not exist.';
    if (text === null) return 'This file is binary or too large.';
    const lines = text.split(/\r?\n/);
    const first = Math.max(1, startLine);
    const last = Math.min(lines.length, endLine < first ? first + MAX_LINES - 1 : endLine, first + MAX_LINES - 1);
    if (first > lines.length) return `This file has ${lines.length} lines.`;
    const rows = lines.slice(first - 1, last).map((line, index) => `${first + index} ${cut(line)}`);
    return `Lines ${first} to ${last} of ${lines.length}:\n${rows.join('\n')}`;
  },
};

/** As many files as fit in one command, also on Windows. */
function takeFitting(files: readonly string[]): readonly string[] {
  let length = 0;
  const end = files.findIndex((file, index) => index >= MAX_MATCHES || (length += file.length + 3) > MAX_COMMAND_LENGTH);
  return end === -1 ? files : files.slice(0, Math.max(1, end));
}

/** Null for paths that try to leave the folder they start in. */
function cleanPath(path: string): string | null {
  const parts = path.replaceAll('\\', '/').split('/').filter((part) => part !== '' && part !== '.');
  return parts.includes('..') || path.includes('\0') ? null : parts.join('/');
}

const cut = (line: string, limit = MAX_LINE_LENGTH) => (line.length > limit ? `${line.slice(0, limit)}…` : line);
const withRest = (rows: readonly string[], limit: number, noun: string) =>
  rows.length > limit ? [...rows.slice(0, limit), `and ${rows.length - limit} more ${noun}`].join('\n') : rows.join('\n');

function shorten(text: string): string {
  const note = '\n(cut off)';
  return text.length > MAX_LOOKUP_LENGTH ? text.slice(0, MAX_LOOKUP_LENGTH - note.length) + note : text;
}
