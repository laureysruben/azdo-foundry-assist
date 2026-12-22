import { odata, type TableClient } from '@azure/data-tables';
import { organizationSettingsSchema, projectSettingsSchema, type History, type OrganizationSettings, type ProjectSettings } from '@assist/shared';
import { z } from 'zod';
import { CALL_TIMEOUT_MS, createTableOnce, isConflict, isMissing } from './tables';

const ORGANIZATION = 'organization';
const CURRENT = 'current';
const HISTORY = 'history-';
const AFTER_HISTORY = 'history.'; // the first key after everything that starts with "history-"
const SHOWN_CHANGES = 10;
const MAX_CHANGE_LINES = 50;
const MAX_CHANGE_LENGTH = 300;
/** A table property holds at most 32,768 characters. */
export const MAX_SETTINGS_LENGTH = 30_000;

export type SettingsTable = Pick<TableClient, 'createTable' | 'getEntity' | 'listEntities' | 'submitTransaction'>;
export interface Saved<T> {
  readonly settings: T;
  /** Null when nothing was saved yet. */
  readonly version: string | null;
}
export type SaveResult = 'saved' | 'changed meanwhile';

export interface SettingsStore {
  getOrganization(): Promise<Saved<OrganizationSettings>>;
  getProject(projectId: string): Promise<Saved<ProjectSettings>>;
  /** Without a project ID it saves the settings of the organization. */
  save(projectId: string | null, next: OrganizationSettings | ProjectSettings, version: string | null, by: string): Promise<SaveResult>;
  getHistory(projectId: string | null): Promise<History>;
}

const rowSchema = z.object({ document: z.string(), etag: z.string() });
const historyRowSchema = z.object({ at: z.string(), by: z.string(), changes: z.string() });

/** One row per scope with its settings as JSON, and one row for every change. */
export function createSettingsStore(table: SettingsTable, now: () => Date = () => new Date()): SettingsStore {
  const ensureTable = createTableOnce(table);

  const read = async <T>(scope: string, schema: z.ZodType<T>): Promise<Saved<T>> => {
    await ensureTable();
    try {
      const { document, etag } = rowSchema.parse(await table.getEntity(scope, CURRENT, { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }));
      return { settings: schema.parse(JSON.parse(document)), version: etag };
    } catch (error) {
      if (isMissing(error)) return { settings: schema.parse({}), version: null };
      throw error;
    }
  };
  const getOrganization = () => read(ORGANIZATION, organizationSettingsSchema);
  const getProject = (projectId: string) => read(projectId, projectSettingsSchema);

  return {
    getOrganization,
    getProject,
    async save(projectId, next, version, by) {
      const current = await (projectId === null ? getOrganization() : getProject(projectId));
      if (current.version !== version) return 'changed meanwhile';
      const partitionKey = projectId ?? ORGANIZATION;
      const at = now();
      const document = { partitionKey, rowKey: CURRENT, document: JSON.stringify(next) };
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
    async getHistory(projectId) {
      await ensureTable();
      const filter = odata`PartitionKey eq ${projectId ?? ORGANIZATION} and RowKey ge ${HISTORY} and RowKey lt ${AFTER_HISTORY}`;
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

/** For example "features.improve.enabled: true → false". */
export function describeChanges(before: unknown, after: unknown): string[] {
  const [old, next] = [new Map(flatten(before)), new Map(flatten(after))];
  const lines = [...new Set([...old.keys(), ...next.keys()])]
    .filter((path) => old.get(path) !== next.get(path))
    .map((path) => `${path}: ${old.get(path) ?? 'not set'} → ${next.get(path) ?? 'not set'}`.slice(0, MAX_CHANGE_LENGTH));
  return lines.length > MAX_CHANGE_LINES ? [...lines.slice(0, MAX_CHANGE_LINES), `and ${lines.length - MAX_CHANGE_LINES} more`] : lines;
}

function flatten(value: unknown, path = ''): [string, string][] {
  if (Array.isArray(value)) return [[path, value.map(nameOf).join(', ') || 'nobody or nothing']];
  if (typeof value !== 'object' || value === null) return [[path, value === null ? 'default' : String(value)]];
  return Object.entries(value).flatMap(([key, child]) => flatten(child, path ? `${path}.${key}` : key));
}

const nameOf = (entry: unknown): string => (typeof entry === 'object' && entry !== null && 'name' in entry ? String(entry.name) : String(entry));
