import { RestError, type TableClient } from '@azure/data-tables';

const MAX_ATTEMPTS = 10;
const BACKOFF_STEP_MS = 20;
const CALL_TIMEOUT_MS = 5_000; // one hanging call must not block the additions waiting behind it
const NOT_FOUND = 404;
const ALREADY_EXISTS = 409;
const CHANGED_MEANWHILE = 412;

export type CounterTable = Pick<TableClient, 'createTable' | 'getEntity' | 'createEntity' | 'updateEntity' | 'listEntities'>;
export type Counts = Readonly<Record<string, number>>;

export interface CounterKey {
  readonly partitionKey: string;
  readonly rowKey: string;
}
export interface CounterRow extends CounterKey {
  readonly counts: Counts;
}

export interface Counters {
  /** Adds the amounts. Resolves to false, without adding, when `allow` refuses the current counts. */
  add(key: CounterKey, amounts: Counts, allow?: (current: Counts) => boolean): Promise<boolean>;
  listSince(partitionKey: string): Promise<readonly CounterRow[]>;
}

/** Counters in Table storage. Etags keep simultaneous additions correct across instances. */
export function createCounters(table: CounterTable): Counters {
  let tableReady: Promise<void> | null = null;
  const ensureTable = () => {
    tableReady ??= table.createTable({ abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }).catch((error: unknown) => {
      tableReady = null; // try again on the next request
      throw error;
    });
    return tableReady;
  };

  // Additions to one counter wait for each other here, so that only other instances can get in between.
  const queues = new Map<string, Promise<unknown>>();
  const inTurn = <T>(name: string, task: () => Promise<T>): Promise<T> => {
    const turn = (queues.get(name) ?? Promise.resolve()).then(task, task);
    queues.set(name, turn);
    const forget = () => {
      if (queues.get(name) === turn) queues.delete(name);
    };
    turn.then(forget, forget);
    return turn;
  };

  const add = async (key: CounterKey, amounts: Counts, allow: (current: Counts) => boolean) => {
    await ensureTable();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const current = await read(table, key);
      if (!allow(current?.counts ?? {})) return false;
      if (await save(table, key, addCounts(current?.counts ?? {}, amounts), current?.etag)) return true;
      await pause(Math.random() * BACKOFF_STEP_MS * (attempt + 1));
    }
    throw new Error('The counter kept changing');
  };

  return {
    add: (key, amounts, allow = () => true) => inTurn(JSON.stringify([key.partitionKey, key.rowKey]), () => add(key, amounts, allow)),
    async listSince(partitionKey) {
      await ensureTable();
      const rows: CounterRow[] = [];
      // partitionKey is a date made by our own code, never user input.
      for await (const entity of table.listEntities({ abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS), queryOptions: { filter: `PartitionKey ge '${partitionKey}'` } })) {
        rows.push({ partitionKey: entity.partitionKey ?? '', rowKey: entity.rowKey ?? '', counts: numbersOf(entity) });
      }
      return rows;
    },
  };
}

const DAY_MS = 86_400_000;
export const toDayKey = (date: Date): string => date.toISOString().slice(0, 10);
export const daysAgo = (date: Date, days: number): string => toDayKey(new Date(date.getTime() - days * DAY_MS));

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function numbersOf(entity: object): Counts {
  return Object.fromEntries(Object.entries(entity).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
}

function addCounts(current: Counts, amounts: Counts): Counts {
  const names = [...new Set([...Object.keys(current), ...Object.keys(amounts)])];
  return Object.fromEntries(names.map((name) => [name, (current[name] ?? 0) + (amounts[name] ?? 0)]));
}

async function read(table: CounterTable, { partitionKey, rowKey }: CounterKey) {
  try {
    const entity = await table.getEntity(partitionKey, rowKey, { abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    return { counts: numbersOf(entity), etag: entity.etag };
  } catch (error) {
    if (hasStatus(error, NOT_FOUND)) return null;
    throw error;
  }
}

/** Resolves to false when another request changed the counter first. */
async function save(table: CounterTable, key: CounterKey, counts: Counts, etag: string | undefined): Promise<boolean> {
  const abortSignal = AbortSignal.timeout(CALL_TIMEOUT_MS);
  try {
    if (etag) await table.updateEntity({ ...counts, ...key }, 'Replace', { etag, abortSignal });
    else await table.createEntity({ ...counts, ...key }, { abortSignal });
    return true;
  } catch (error) {
    if (hasStatus(error, ALREADY_EXISTS) || hasStatus(error, CHANGED_MEANWHILE)) return false;
    throw error;
  }
}

function hasStatus(error: unknown, status: number): boolean {
  return error instanceof RestError && error.statusCode === status;
}
