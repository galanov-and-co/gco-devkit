/**
 * The scheduler's own table. Only `schedule()` creates it; a read or a `cancel()` on an object without it creates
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

const TABLE_EXISTS = `SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?`;

/** Applies the steps a table at `from` has not had, and records the version they reach. */
function upgrade(storage: DurableObjectStorage, steps: readonly TableStep[], from: number): void {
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

/** The version a table found in storage is at. */
function storedVersion(storage: DurableObjectStorage): number {
  const version = storage.kv.get<number>(VERSION_KEY);
  return typeof version === 'number' ? version : 1;
}

/**
 * The table's state for one wake: whether it exists, checked at the first access, and kept in memory after that.
 * A new scheduler, built by the next wake, checks again.
 */
export class TaskTable {
  #exists: boolean | undefined;

  constructor(
    private readonly storage: DurableObjectStorage,
    private readonly steps: readonly TableStep[] = TABLE_STEPS,
  ) {}

  /** Whether the table is known to exist in this wake, without a check. */
  get known(): boolean {
    return this.#exists === true;
  }

  /** Whether the table exists, with no version check, so it never writes: for `status()`. */
  exists(): boolean {
    return this.#exists ?? this.#found();
  }

  /**
   * For reads and `cancel()`: whether the table exists. The first call in a wake checks; the first that finds it
   * runs the version check. Creates nothing.
   */
  readable(): boolean {
    if (this.#exists === undefined) {
      const found = this.#found();
      if (found) {
        // Known only once its steps applied: a step that throws is tried again at the next access.
        upgrade(this.storage, this.steps, storedVersion(this.storage));
      }
      this.#exists = found;
    }
    return this.#exists;
  }

  /** For `schedule()`: makes sure the table exists. After the first call in a wake, it runs no statement. */
  writable(now: number): void {
    if (this.#exists === true) {
      return;
    }
    if (this.#found()) {
      upgrade(this.storage, this.steps, storedVersion(this.storage));
    } else {
      this.storage.transactionSync(() => {
        this.storage.sql.exec(CREATE_TABLE);
        this.storage.sql.exec(CREATE_DUE_AT_INDEX);
        this.storage.sql.exec(CREATE_FAILED_AT_INDEX);
        this.storage.sql.exec(CREATE_ENDED_INDEX);
        // A new table has no failed rows: the daily step's first run is a day from now.
        this.storage.kv.put(FAILED_CHECKED_KEY, now);
      });
      upgrade(this.storage, this.steps, 1);
    }
    this.#exists = true;
  }

  /** Forgets what this wake knows, after a statement found the table gone. */
  forget(): void {
    this.#exists = undefined;
  }

  #found(): boolean {
    return this.storage.sql.exec(TABLE_EXISTS, TABLE).toArray().length > 0;
  }
}
