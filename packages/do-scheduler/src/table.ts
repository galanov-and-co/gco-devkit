/**
 * The scheduler's own table. Only `scheduleTask()` creates it; a read or a `cancelTask()` on an object without it creates
 * nothing. Its version lives in the object's synchronous KV store, readable without the table: no record means the
 * first version, and each step in `TABLE_STEPS` moves the table one version on, once per object.
 */

export const TABLE = '__scheduled_task';
export const DUE_AT_INDEX = '__scheduled_task_by_due_at';

/** The partial index on failed rows: `status()` and the daily step read them through it. */
export const FAILED_AT_INDEX = '__scheduled_task_by_failed_at';
/** The partial index on failed rows that hold no next run: the deletion reads only these. */
export const ENDED_INDEX = '__scheduled_task_ended_by_failed_at';

/** The KV key holding the table's version. */
export const VERSION_KEY = '__scheduled_task.version';
/** The KV key holding when the daily failed-task step last ran (Unix ms). */
export const FAILED_CHECKED_KEY = '__scheduled_task.failed_checked_at';

/** One change to the table, from the version before it to its own. */
export type TableStep = (sql: SqlStorage) => void;

/** The table's changes after its first version, oldest first. The table is at version `TABLE_STEPS.length + 1`. */
export const TABLE_STEPS: readonly TableStep[] = [];

const CREATE_TABLE = `CREATE TABLE ${TABLE} (
  task TEXT NOT NULL,
  ref TEXT NOT NULL,
  due_at INTEGER,
  cron TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  failed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (task, ref)
) STRICT, WITHOUT ROWID`;

// Holds only armed rows. Every read of armed rows filters on `due_at`, so its condition implies this one's and
// SQLite can use the index.
const CREATE_DUE_AT_INDEX = `CREATE INDEX ${DUE_AT_INDEX} ON ${TABLE} (due_at) WHERE due_at IS NOT NULL`;
const CREATE_FAILED_AT_INDEX = `CREATE INDEX ${FAILED_AT_INDEX} ON ${TABLE} (failed_at) WHERE failed_at IS NOT NULL`;
const CREATE_ENDED_INDEX = `CREATE INDEX ${ENDED_INDEX} ON ${TABLE} (failed_at) WHERE failed_at IS NOT NULL AND due_at IS NULL`;

// Reads the schema SQLite already holds in memory: no row is read, where a scan of `sqlite_master` reads one per table
// and index of the object.
const TABLE_EXISTS = `SELECT 1 AS found FROM pragma_table_info('${TABLE}') LIMIT 1`;

/**
 * Brings a table found in storage up to date: applies the steps it has not had and records the version they reach. No
 * version record means the first version.
 */
function upgrade(storage: DurableObjectStorage, steps: readonly TableStep[]): void {
  if (steps.length === 0) {
    return;
  }
  const from = storage.kv.get<number>(VERSION_KEY) ?? 1;
  const target = steps.length + 1;
  if (from >= target) {
    return;
  }
  storage.transactionSync(() => {
    for (const step of steps.slice(from - 1)) {
      step(storage.sql);
    }
    storage.kv.put(VERSION_KEY, target);
  });
}

/**
 * Whether the table exists, asked of storage at each access and never remembered: a transaction rolled back takes a new
 * table with it, and a `deleteAll()` any table.
 */
export class TaskTable {
  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly steps: readonly TableStep[] = TABLE_STEPS,
  ) {}

  /** Whether the table exists, with no version check, so it never writes: for `status()`. */
  exists(): boolean {
    return this.storage.sql.exec(TABLE_EXISTS).toArray().length > 0;
  }

  /** For reads and `cancelTask()`: whether the table exists, brought up to date when it does. Creates nothing. */
  readable(): boolean {
    if (!this.exists()) {
      return false;
    }
    upgrade(this.storage, this.steps);
    return true;
  }

  /** For `scheduleTask()`: makes sure the table exists. */
  writable(now: number): void {
    if (this.readable()) {
      return;
    }
    this.storage.transactionSync(() => {
      this.storage.sql.exec(CREATE_TABLE);
      this.storage.sql.exec(CREATE_DUE_AT_INDEX);
      this.storage.sql.exec(CREATE_FAILED_AT_INDEX);
      this.storage.sql.exec(CREATE_ENDED_INDEX);
      // A new table has no failed rows: the daily step's first run is a day from now.
      this.storage.kv.put(FAILED_CHECKED_KEY, now);
    });
    upgrade(this.storage, this.steps);
  }
}
