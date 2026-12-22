import { fieldToText, type ProjectSettings, type Source } from '@assist/shared';
import { z } from 'zod';
import { readFile, type Read } from './azdoReader';
import { describeError, type Log } from './http';

export const MAX_PROFILE_LENGTH = 12_000;
const MAX_RELATED = 60;
const MAX_LINKED = 10;
const DETAILED_LENGTH = 1_500;
const PARENT = 'System.LinkTypes.Hierarchy-Reverse';
const CHILD = 'System.LinkTypes.Hierarchy-Forward';

const itemSchema = z.object({
  fields: z.record(z.string(), z.unknown()),
  relations: z.array(z.object({ rel: z.string(), url: z.string() })).nullish(),
});
export const workItemsSchema = z.object({ value: z.array(z.object({ id: z.number(), fields: z.record(z.string(), z.unknown()) }).nullable()) });

export interface RelatedItem {
  readonly label: string;
  readonly relation: 'parent' | 'sibling' | 'child' | 'linked';
  readonly type: string;
  readonly title: string;
  readonly state: string;
  readonly description?: string;
}
export interface ProductContext {
  readonly profile: string;
  readonly related: readonly RelatedItem[];
  readonly sources: readonly Source[];
}
export const NO_CONTEXT: ProductContext = { profile: '', related: [], sources: [] };

interface ContextOptions {
  readonly read: Read;
  /** The address of the organization, for links. */
  readonly root: string;
  readonly projectId: string;
  /** 0 for a work item that was never saved. */
  readonly workItemId: number;
  readonly settings: ProjectSettings;
  readonly log: Log;
}

/** What the model gets besides the work item. A part that cannot be read is left out. */
export async function loadProductContext(options: ContextOptions): Promise<ProductContext> {
  const optional = async <T>(what: string, load: Promise<T>, fallback: T): Promise<T> =>
    load.catch((error: unknown) => {
      options.log('info', 'Context left out', { what, projectId: options.projectId, ...describeError(error) });
      return fallback;
    });
  const [profile, related] = await Promise.all([optional('profile', readProfile(options), ''), optional('related items', readRelated(options), [])]);
  const { root, projectId, settings } = options;
  const profileSource = settings.profile && profile
    ? [{ label: 'profile', title: `Product profile (${settings.profile.path})`, url: `${root}/${projectId}/_git/${settings.profile.repositoryId}?${new URLSearchParams({ path: settings.profile.path })}` }]
    : [];
  return { profile, related, sources: [...profileSource, ...related.map(({ label, title }) => toItemSource(root, projectId, label, title))] };
}

export const toItemSource = (root: string, projectId: string, label: string, title: string): Source => ({
  label, title: `${label} ${title}`, url: `${root}/${projectId}/_workitems/edit/${label.replace('#', '')}`,
});

const readProfile = async ({ read, projectId, settings: { profile } }: ContextOptions): Promise<string> =>
  profile ? readFile(read, projectId, profile.repositoryId, profile.path, MAX_PROFILE_LENGTH) : '';

async function readRelated({ read, projectId, workItemId }: ContextOptions): Promise<readonly RelatedItem[]> {
  if (workItemId === 0) return [];
  const readItem = (id: number) => read(`${projectId}/_apis/wit/workitems/${id}`, itemSchema, { query: { $expand: 'relations' } });
  const [item, { name: project }] = await Promise.all([readItem(workItemId), read(`_apis/projects/${projectId}`, z.object({ name: z.string() }))]);
  // The access rules were checked for this project only.
  if (item.fields['System.TeamProject'] !== project) return [];
  const [parentId] = linksOf(item, (rel) => rel === PARENT);
  const parent = parentId === undefined ? null : await readItem(parentId).catch(() => null); // it can be in a project that this person cannot open
  const relations = new Map<number, RelatedItem['relation']>([
    ...(parentId === undefined ? [] : [[parentId, 'parent'] as const]),
    ...linksOf(item, (rel) => rel === CHILD).map((id) => [id, 'child'] as const),
    ...linksOf(item, (rel) => rel !== PARENT && rel !== CHILD).slice(0, MAX_LINKED).map((id) => [id, 'linked'] as const),
    ...(parent ? linksOf(parent, (rel) => rel === CHILD) : []).filter((id) => id !== workItemId).map((id) => [id, 'sibling'] as const),
  ].slice(0, MAX_RELATED));
  if (relations.size === 0) return [];

  const fields = ['System.WorkItemType', 'System.Title', 'System.State', 'System.TeamProject', 'System.Description'];
  const { value } = await read('_apis/wit/workitems', workItemsSchema, { query: { ids: [...relations.keys()].join(','), fields: fields.join(','), errorPolicy: 'omit' } });
  return value.flatMap((entry) => {
    const relation = entry && relations.get(entry.id);
    // The assistant can be turned off in another project, so nothing from there goes to the model.
    if (!entry || !relation || entry.fields['System.TeamProject'] !== project) return [];
    const [type = '', title = '', state = ''] = fields.map((name) => String(entry.fields[name] ?? ''));
    const isDetailed = relation === 'parent' || relation === 'linked';
    return [{ label: `#${entry.id}`, relation, type, title, state, ...(isDetailed ? { description: fieldToText(entry.fields['System.Description'], DETAILED_LENGTH) } : {}) }];
  });
}

function linksOf({ relations }: z.infer<typeof itemSchema>, matches: (rel: string) => boolean): number[] {
  return (relations ?? []).flatMap(({ rel, url }) => {
    const id = rel.includes('.Remote.') ? undefined : /\/workItems\/(\d+)$/i.exec(url)?.[1];
    return id && matches(rel) ? [Number(id)] : [];
  });
}
