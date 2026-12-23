import { fieldToText, type LookupTool, type ProductLookup, type Source } from '@assist/shared';
import { z } from 'zod';
import { readFile, type Read } from './azdoReader';
import { createExclusionReader } from './exclusionReader';
import { describeError, type Log } from './http';
import { toItemSource, workItemsSchema } from './productContext';

const MAX_ANSWER_LENGTH = 6_000;
const MAX_FOUND = 8;
const MAX_FILES = 4;
const MAX_FILE_LENGTH = 300_000;
const ITEM_LENGTH = 700;
const PAGE_LENGTH = 2_500;
const AROUND_MATCH = 500;
const MATCHES_PER_FILE = 2;

const projectSchema = z.object({ name: z.string() });
const resultsOf = <T extends z.ZodType>(result: T) => z.object({ results: z.array(result) });
const itemHitSchema = z.object({ fields: z.object({ 'system.id': z.coerce.number() }) });
const wikiHitSchema = z.object({ path: z.string(), wiki: z.object({ id: z.string(), name: z.string() }), hits: z.array(z.object({ highlights: z.array(z.string()) })).default([]) });
const codeHitSchema = z.object({
  path: z.string(),
  repository: z.object({ id: z.string(), name: z.string() }),
  matches: z.record(z.string(), z.array(z.object({ charOffset: z.number() }))).default({}),
});

const wikisSchema = z.object({ value: z.array(z.object({ id: z.string(), repositoryId: z.string(), mappedPath: z.string().default('/') })) });

export interface LookupAnswer {
  readonly text: string;
  readonly sources: readonly Source[];
  /** Why it could not search, for the person who asked. */
  readonly problem?: string;
}
export type RunProductLookup = (lookup: ProductLookup) => Promise<LookupAnswer>;
type Search = (query: string) => Promise<LookupAnswer>;

interface LookupOptions {
  readonly read: Read;
  readonly root: string;
  readonly projectId: string;
  readonly log: Log;
}

/** Searches in one project with the caller's own token. Answers with text for the model and the places it came from. */
export function createProductLookups({ read, root, projectId, log }: LookupOptions): RunProductLookup {
  const getName = once(async () => (await read(`_apis/projects/${projectId}`, projectSchema)).name);
  const search = async <T extends z.ZodType>(kind: string, projectFilter: string, query: string, top: number, hit: T) => {
    const filters = { [projectFilter]: [await getName()] };
    return (await read(`_apis/search/${kind}searchresults`, resultsOf(hit), { host: 'almsearch.dev.azure.com', body: { searchText: query, $skip: 0, $top: top, filters } })).results;
  };

  const workItems: Search = async (query) => {
    const hits = await search('workitem', 'System.TeamProject', query, MAX_FOUND, itemHitSchema);
    if (hits.length === 0) return NOTHING;
    const fields = ['System.WorkItemType', 'System.Title', 'System.State', 'System.Description'];
    const ids = hits.map(({ fields: found }) => found['system.id']).join(',');
    const { value } = await read('_apis/wit/workitems', workItemsSchema, { query: { ids, fields: fields.join(','), errorPolicy: 'omit' } });
    return combine(value.flatMap((item) => {
      if (!item) return [];
      const [type, title, state] = fields.map((name) => String(item.fields[name] ?? ''));
      const source = toItemSource(root, projectId, `#${item.id}`, title ?? '');
      return [{ source, text: `${type}, ${state}: ${title}\n${fieldToText(item.fields['System.Description'], ITEM_LENGTH)}` }];
    }));
  };

  const getExclusions = createExclusionReader(read, projectId);
  const getWikis = once(async () => (await read(`${projectId}/_apis/wiki/wikis`, wikisSchema)).value);
  const wiki: Search = async (query) => {
    const [hits, wikis] = await Promise.all([search('wiki', 'Project', query, MAX_FILES, wikiHitSchema), getWikis()]);
    const found = await Promise.all(hits.map(skipFailed(async (hit) => {
      const { repositoryId, mappedPath } = wikis.find(({ id }) => id === hit.wiki.id) ?? {};
      if (!repositoryId || !mappedPath) return null;
      // A wiki can be a folder of a repository with code. It is not documented whether the path includes that folder.
      const file = hit.path.startsWith(`${mappedPath}/`) ? hit.path.slice(mappedPath.length) : hit.path;
      const isExcluded = await getExclusions(repositoryId);
      if (isExcluded(file) || isExcluded(`${mappedPath}${file}`.replaceAll('//', '/'))) return null;

      const path = toPagePath(file);
      const text = await read(`${projectId}/_apis/wiki/wikis/${encodeURIComponent(hit.wiki.id)}/pages`, z.object({ content: z.string().default('') }), { query: { path, includeContent: 'true' } })
        .then(({ content }) => content.slice(0, PAGE_LENGTH))
        .catch(() => hit.hits.flatMap(({ highlights }) => highlights).join('\n').replace(/<\/?highlighthit>/g, '')); // the parts that matched
      const url = `${root}/${projectId}/_wiki/wikis/${encodeURIComponent(hit.wiki.name)}?${new URLSearchParams({ pagePath: path })}`;
      return { source: { label: `wiki:${path}`, title: `Wiki: ${path}`, url }, text };
    })));
    return combine(found.filter((page) => page !== null));
  };

  const code: Search = async (query) => {
    const hits = await search('code', 'Project', query, MAX_FILES * 2, codeHitSchema);
    const found = await Promise.all(hits.map(skipFailed(async ({ repository, path, matches }) => {
      if ((await getExclusions(repository.id))(path)) return null;
      const content = await readFile(read, projectId, repository.id, path, MAX_FILE_LENGTH);
      const url = `${root}/${projectId}/_git/${encodeURIComponent(repository.name)}?${new URLSearchParams({ path })}`;
      return { source: { label: `${repository.name}${path}`, title: `${repository.name}${path}`, url }, text: showMatches(content, matches.content ?? []) };
    })));
    return combine(found.filter((file) => file !== null).slice(0, MAX_FILES));
  };

  const searches: Readonly<Record<LookupTool, Search>> = { workItems, wiki, code };
  return async ({ tool, query }) => {
    if (query.trim() === '') return { text: 'Give words to search for.', sources: [] };
    try {
      return await searches[tool](query.trim());
    } catch (error) {
      const details = describeError(error);
      log('info', 'Search failed', { tool, projectId, ...details });
      return { text: 'This search is not available.', sources: [], problem: `${SEARCH_NAMES[tool]} could not be searched (${details.status ?? details.error}).` }; // for example no permission, or code search is not installed
    }
  };
}

const SEARCH_NAMES: Readonly<Record<LookupTool, string>> = { workItems: 'Work items', wiki: 'The wiki', code: 'Code' };
const NOTHING: LookupAnswer = { text: 'Nothing found.', sources: [] };
function combine(found: readonly { readonly source: Source; readonly text: string }[]): LookupAnswer {
  if (found.length === 0) return NOTHING;
  const share = Math.floor(MAX_ANSWER_LENGTH / found.length);
  return { text: found.map(({ source, text }) => `[${source.label}]\n${text}`.slice(0, share)).join('\n\n'), sources: found.map(({ source }) => source) };
}

function showMatches(content: string, matches: readonly { readonly charOffset: number }[]): string {
  const offsets = matches.length > 0 ? matches.slice(0, MATCHES_PER_FILE).map(({ charOffset }) => charOffset) : [0];
  return offsets.map((offset) => content.slice(Math.max(0, offset - AROUND_MATCH), offset + AROUND_MATCH)).join('\n…\n');
}

/** The search returns the file of a page, in which "-" is a space and "%2D" a dash. */
function toPagePath(file: string): string {
  const path = file.replace(/\.md$/i, '').replaceAll('-', ' ');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loaded: Promise<T> | null = null;
  return () => (loaded ??= load());
}
/** The search can list a file that was moved or deleted since. One such file must not hide the rest. */
const skipFailed = <T, R>(run: (item: T) => Promise<R | null>) => (item: T): Promise<R | null> => run(item).catch(() => null);
