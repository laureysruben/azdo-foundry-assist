import { odata, type TableClient } from '@azure/data-tables';
import {
  organizationSettingsSchema, projectSettingsSchema, reviewSettingsSchema,
  type History, type OrganizationSettings, type ProjectSettings, type ReviewSettings,
} from '@assist/shared';
import { z } from 'zod';
import { CALL_TIMEOUT_MS, createTableOnce, isConflict, isMissing } from './tables';

const CURRENT = 'current';
const HISTORY = 'history-';
const AFTER_HISTORY = 'history.'; // the first key after everything that starts with "history-"
const SHOWN_CHANGES = 10;
const MAX_CHANGE_LINES = 50;
const MAX_CHANGE_LENGTH = 300;
const MAX_VALUE_LENGTH = 120;
/** A table property holds at most 32,768 characters, so longer settings are split over part0, part1 and so on. */
const PART_LENGTH = 30_000;

export type SettingsTable = Pick<TableClient, 'createTable' | 'getEntity' | 'listEntities' | 'submitTransaction'>;
export interface Saved<T> {
  readonly settings: T;
  /** Null when nothing was saved yet. */
  readonly version: string | null;
}
/** What a document holds the settings of. Each scope has its own version and history. */
export type Scope = { readonly kind: 'organization' } | { readonly kind: 'project' | 'reviews'; readonly projectId: string };
export type AnySettings = OrganizationSettings | ProjectSettings | ReviewSettings;
export type SaveResult = 'saved' | 'changed meanwhile';

export interface SettingsStore {
  getOrganization(): Promise<Saved<OrganizationSettings>>;
  getProject(projectId: string): Promise<Saved<ProjectSettings>>;
  getReviews(projectId: string): Promise<Saved<ReviewSettings>>;
  save(scope: Scope, next: AnySettings, version: string | null, by: string): Promise<SaveResult>;
  getHistory(scope: Scope): Promise<History>;
}

const SCHEMAS = { organization: organizationSettingsSchema, project: projectSettingsSchema, reviews: reviewSettingsSchema } as const;
const partitionOf = (scope: Scope): string => (scope.kind === 'organization' ? 'organization' : scope.kind === 'project' ? scope.projectId : `${scope.projectId}-reviews`);

const rowSchema = z.looseObject({ etag: z.string() });
const historyRowSchema = z.object({ at: z.string(), by: z.string(), changes: z.string() });

/** One row per scope with its settings as JSON, and one row for every change. */
export function createSettingsStore(table: SettingsTable, now: () => Date = () => new Date()): SettingsStore {
  const ensureTable = createTableOnce(table);

  const read = async <T extends AnySettings>(scope: Scope): Promise<Saved<T>> => {
    const schema = SCHEMAS[scope.kind] as unknown as z.ZodType<T>;
    await ensureTable();
    try {
      const row = rowSchema.parse(await table.getEntity(partitionOf(scope), CURRENT, { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }));
      return { settings: schema.parse(JSON.parse(joinParts(row))), version: row.etag };
    } catch (error) {
      if (isMissing(error)) return { settings: schema.parse({}), version: null };
      throw error;
    }
  };

  return {
    getOrganization: () => read<OrganizationSettings>({ kind: 'organization' }),
    getProject: (projectId) => read<ProjectSettings>({ kind: 'project', projectId }),
    getReviews: (projectId) => read<ReviewSettings>({ kind: 'reviews', projectId }),
    async save(scope, next, version, by) {
      const current = await read(scope);
      if (current.version !== version) return 'changed meanwhile';
      const partitionKey = partitionOf(scope);
      const at = now();
      const document = { partitionKey, rowKey: CURRENT, ...splitParts(JSON.stringify(next)) };
      // The newest change sorts first. The random part keeps two changes in one millisecond apart.
      const order = String(Number.MAX_SAFE_INTEGER - at.getTime()).padStart(16, '0');
      const change = {
        partitionKey, rowKey: `${HISTORY}${order}-${crypto.randomUUID()}`,
        at: at.toISOString(), by, changes: JSON.stringify(describeChanges(current.settings, next)),
      };
      try {
        // Together, so that no change is ever missing from the history.
        await table.submitTransaction([
          version === null ? ['create', document] : ['update', document, 'Replace', { etag: version }],
          ['create', change],
        ], { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
        return 'saved';
      } catch (error) {
        if (isConflict(error)) return 'changed meanwhile';
        throw error;
      }
    },
    async getHistory(scope) {
      await ensureTable();
      const filter = odata`PartitionKey eq ${partitionOf(scope)} and RowKey ge ${HISTORY} and RowKey lt ${AFTER_HISTORY}`;
      const pages = table.listEntities({ abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS), queryOptions: { filter } }).byPage({ maxPageSize: SHOWN_CHANGES });
      for await (const page of pages) {
        return page.map((entity) => {
          const { at, by, changes } = historyRowSchema.parse(entity);
          return { at, by, changes: z.array(z.string()).parse(JSON.parse(changes)) };
        });
      }
      return [];
    },
  };
}

const splitParts = (text: string): Record<string, string> =>
  Object.fromEntries(Array.from({ length: Math.ceil(text.length / PART_LENGTH) }, (_, i) => [`part${i}`, text.slice(i * PART_LENGTH, (i + 1) * PART_LENGTH)]));

function joinParts(row: Readonly<Record<string, unknown>>): string {
  const count = Object.keys(row).filter((key) => /^part\d+$/.test(key)).length;
  return Array.from({ length: count }, (_, i) => z.string().parse(row[`part${i}`])).join('');
}

/** For example "features.improve.enabled: true → false". */
export function describeChanges(before: unknown, after: unknown): string[] {
  const [all, allNext] = [flatten(before), flatten(after)];
  // "profile" can be empty on one side and have parts on the other. The lines of the parts say enough.
  const withoutParents = (entries: [string, unknown][], others: [string, unknown][]) =>
    new Map(entries.filter(([path]) => !others.some(([other]) => other.startsWith(`${path}.`))));
  const [old, next] = [withoutParents(all, allNext), withoutParents(allNext, all)];
  const lines = [...new Set([...old.keys(), ...next.keys()])].flatMap((path) => {
    const change = describeChange(old.get(path), next.get(path));
    return change ? [`${path}: ${change}`.slice(0, MAX_CHANGE_LENGTH)] : [];
  });
  return lines.length > MAX_CHANGE_LINES ? [...lines.slice(0, MAX_CHANGE_LINES), `and ${lines.length - MAX_CHANGE_LINES} more`] : lines;
}

/** Null when nothing changed. Lists name only what was added and removed. */
function describeChange(before: unknown, after: unknown): string | null {
  if (!Array.isArray(before) || !Array.isArray(after)) {
    if (JSON.stringify(before) === JSON.stringify(after)) return null;
    return [before, after].some(isLongText) ? 'changed' : `${describeValue(before)} → ${describeValue(after)}`;
  }
  const missingFrom = (others: readonly unknown[], entries: readonly unknown[]) => {
    const ids = new Set(others.map(idOf));
    return entries.filter((entry) => !ids.has(idOf(entry))).map(nameOf).join(', ');
  };
  const [added, removed] = [missingFrom(before, after), missingFrom(after, before)];
  return [added && `added ${added}`, removed && `removed ${removed}`].filter(Boolean).join('; ') || null;
}

function flatten(value: unknown, path = ''): [string, unknown][] {
  if (Array.isArray(value) || typeof value !== 'object' || value === null) return [[path, value]];
  return Object.entries(value).flatMap(([key, child]) => flatten(child, path ? `${path}.${key}` : key));
}

const isLongText = (value: unknown): boolean => typeof value === 'string' && (value.length > MAX_VALUE_LENGTH || value.includes('\n'));

function describeValue(value: unknown): string {
  if (Array.isArray(value)) return value.map(nameOf).join(', ') || 'nobody';
  if (value === undefined) return 'not set';
  if (value === '') return 'empty';
  return value === null ? 'default' : String(value);
}

const propertyOf = (entry: unknown, key: string): string =>
  typeof entry === 'object' && entry !== null && key in entry ? String((entry as Record<string, unknown>)[key]) : String(entry);
const idOf = (entry: unknown): string => propertyOf(entry, 'id');
const nameOf = (entry: unknown): string => propertyOf(entry, 'name');
