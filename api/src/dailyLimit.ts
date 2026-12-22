import { RestError, type TableClient } from '@azure/data-tables';

const MAX_ATTEMPTS = 5;
const NOT_FOUND = 404;
const ALREADY_EXISTS = 409;
const CHANGED_MEANWHILE = 412;

export type UsageTable = Pick<TableClient, 'createTable' | 'getEntity' | 'createEntity' | 'updateEntity'>;

/** Counts one request for the user. Resolves to false when today's limit is already reached. */
export type UseDailyLimit = (userId: string) => Promise<boolean>;

interface DailyLimitOptions {
  readonly table: UsageTable;
  readonly limit: number;
  readonly now?: () => Date;
}

/**
 * Keeps one row per user per UTC day. Etags make simultaneous requests safe across instances.
 * Throws when storage fails, so that callers can refuse the request instead of losing the limit.
 */
export function createDailyLimit({ table, limit, now = () => new Date() }: DailyLimitOptions): UseDailyLimit {
  let tableReady: Promise<void> | null = null;
  const ensureTable = () => {
    tableReady ??= table.createTable().catch((error: unknown) => {
      tableReady = null; // try again on the next request
      throw error;
    });
    return tableReady;
  };

  return async function useDailyLimit(userId) {
    await ensureTable();
    const key = { partitionKey: now().toISOString().slice(0, 10), rowKey: userId };
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const usage = await readUsage(table, key);
      if (usage && usage.count >= limit) return false;
      if (await saveUsage(table, key, usage)) return true;
    }
    throw new Error('The usage count kept changing');
  };
}

interface UsageKey {
  readonly partitionKey: string;
  readonly rowKey: string;
}
interface Usage {
  readonly count: number;
  readonly etag: string;
}

async function readUsage(table: UsageTable, { partitionKey, rowKey }: UsageKey): Promise<Usage | null> {
  try {
    const { count, etag } = await table.getEntity<{ count: number }>(partitionKey, rowKey);
    return { count, etag };
  } catch (error) {
    if (hasStatus(error, NOT_FOUND)) return null;
    throw error;
  }
}

/** Resolves to false when another request changed the count first. */
async function saveUsage(table: UsageTable, key: UsageKey, usage: Usage | null): Promise<boolean> {
  try {
    if (usage) await table.updateEntity({ ...key, count: usage.count + 1 }, 'Replace', { etag: usage.etag });
    else await table.createEntity({ ...key, count: 1 });
    return true;
  } catch (error) {
    if (hasStatus(error, ALREADY_EXISTS) || hasStatus(error, CHANGED_MEANWHILE)) return false;
    throw error;
  }
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof RestError && error.statusCode === status;
}
