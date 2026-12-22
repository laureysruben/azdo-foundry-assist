import { RestError, type TableClient } from '@azure/data-tables';

export const CALL_TIMEOUT_MS = 5_000; // one hanging call must not block the requests waiting behind it
const NOT_FOUND = 404;
const ALREADY_EXISTS = 409;
const CHANGED_MEANWHILE = 412;

/** Creates the table before its first use, once per instance. */
export function createTableOnce(table: Pick<TableClient, 'createTable'>): () => Promise<void> {
  let ready: Promise<void> | null = null;
  return () => {
    ready ??= table.createTable({ abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS) }).catch((error: unknown) => {
      ready = null; // try again on the next request
      throw error;
    });
    return ready;
  };
}

const hasStatus = (error: unknown, status: number): boolean => error instanceof RestError && error.statusCode === status;

export const isMissing = (error: unknown): boolean => hasStatus(error, NOT_FOUND);
/** Another request created or changed the row first. */
export const isConflict = (error: unknown): boolean => hasStatus(error, ALREADY_EXISTS) || hasStatus(error, CHANGED_MEANWHILE);
