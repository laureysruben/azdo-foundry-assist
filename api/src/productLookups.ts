import { fieldToText, type LookupTool, type ProductLookup, type Source } from '@assist/shared';
import { createExclusions, parseRules, RULES_PATH, type IsExcluded } from '@assist/shared/files';
import { z } from 'zod';
import { readFile, type Read } from './azdoReader';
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

export interface LookupAnswer {
  readonly text: string;
  readonly sources: readonly Source[];
}
export type RunProductLookup = (lookup: ProductLookup) => Promise<LookupAnswer>;
type Search = (query: string) => Promise<LookupAnswer>;

interface LookupOptions {
  readonly read: Read;
  readonly root: string;
  readonly projectId: string;
}

/** Searches in one project with the caller's own token. Answers with text for the model and the places it came from. */
export function createProductLookups({ read, root, projectId }: LookupOptions): RunProductLookup {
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

  const wiki: Search = async (query) => {
    const hits = await search('wiki', 'Project', query, MAX_FILES, wikiHitSchema);
    return combine(await Promise.all(hits.map(async (hit) => {
      const path = toPagePath(hit.path);
      const text = await read(`${projectId}/_apis/wiki/wikis/${encodeURIComponent(hit.wiki.id)}/pages`, z.object({ content: z.string().default('') }), { query: { path, includeContent: 'true' } })
        .then(({ content }) => content.slice(0, PAGE_LENGTH))
        .catch(() => hit.hits.flatMap(({ highlights }) => highlights).join('\n').replace(/<\/?highlighthit>/g, '')); // the parts that matched
      const url = `${root}/${projectId}/_wiki/wikis/${encodeURIComponent(hit.wiki.name)}?${new URLSearchParams({ pagePath: path })}`;
      return { source: { label: `wiki:${path}`, title: `Wiki: ${path}`, url }, text };
    })));
  };

  const getExclusions = rememberBy(async (repositoryId: string): Promise<IsExcluded> => {
    const rules = await readFile(read, projectId, repositoryId, RULES_PATH, MAX_FILE_LENGTH).catch((error: unknown) => {
      if ((error as { status?: unknown }).status === 404) return undefined;
      throw error;
    });
    return createExclusions(parseRules(rules));
  });
  const code: Search = async (query) => {
    const hits = await search('code', 'Project', query, MAX_FILES * 2, codeHitSchema);
    const allowed = await Promise.all(hits.map(async ({ repository, path }) => !(await getExclusions(repository.id))(path)));
    const files = hits.filter((_hit, index) => allowed[index]).slice(0, MAX_FILES);
    return combine(await Promise.all(files.map(async ({ repository, path, matches }) => {
      const content = await readFile(read, projectId, repository.id, path, MAX_FILE_LENGTH);
      const url = `${root}/${projectId}/_git/${encodeURIComponent(repository.name)}?${new URLSearchParams({ path })}`;
      return { source: { label: `${repository.name}${path}`, title: `${repository.name}${path}`, url }, text: showMatches(content, matches.content ?? []) };
    })));
  };

  const searches: Readonly<Record<LookupTool, Search>> = { workItems, wiki, code };
  return async ({ tool, query }) => {
    if (query.trim() === '') return { text: 'Give words to search for.', sources: [] };
    try {
      return await searches[tool](query.trim());
    } catch {
      return { text: 'This search is not available.', sources: [] }; // for example no permission, or code search is not installed
    }
  };
}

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
function rememberBy<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const loaded = new Map<string, Promise<T>>();
  return (key) => {
    const value = loaded.get(key) ?? load(key);
    loaded.set(key, value);
    return value;
  };
}
