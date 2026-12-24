import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/durable-sqlite';
import { migrate } from 'drizzle-orm/durable-sqlite/migrator';
import { describe, expect, it } from 'vitest';

import type { PostStepObject } from './post-step-object';

/**
 * The object post-step's output, applied in an object. Each case under `fixtures/post-step/`
 * holds a class directory drizzle-kit 0.31.11 wrote (`kit/`) and the post-step's output for it (`post/`), which
 * create-gco-app's `devkit-object-post-step.unit.test.ts` regenerates and compares. Here every case's migrations up
 * to its last are applied through drizzle-orm's object migrator, a row is seeded twice in every table, and the last
 * migration is applied: the schema then matches the case's last snapshot (`STRICT`, `WITHOUT ROWID`, columns,
 * foreign keys, indexes, checks and views), every surviving row keeps its values, the keys are intact and an orphan
 * row is refused.
 */

declare global {
  /** Vite's `import.meta.glob`, as this test calls it: the host's types do not include `vite/client`. */
  interface ImportMeta {
    glob<T>(
      pattern: string,
      options: { import: 'default'; eager: true; query?: string },
    ): Record<string, T>;
  }
}

interface Column {
  name: string;
  type: string;
  primaryKey: boolean;
  notNull: boolean;
  generated?: unknown;
}
interface ForeignKey {
  tableTo: string;
  columnsFrom: string[];
  columnsTo: string[];
  onDelete?: string;
  onUpdate?: string;
}
interface Table {
  name: string;
  columns: Record<string, Column>;
  indexes: Record<string, { name: string; isUnique: boolean }>;
  foreignKeys: Record<string, ForeignKey>;
  checkConstraints: Record<string, { name: string }>;
}
interface Snapshot {
  tables: Record<string, Table>;
  views: Record<string, unknown>;
  _meta: { tables: Record<string, string>; columns: Record<string, string> };
}
interface Journal {
  entries: { idx: number; tag: string; when: number; breakpoints: boolean }[];
}

const ROOT = './fixtures/post-step/';
const journals = import.meta.glob<Journal>('./fixtures/post-step/*/kit/meta/_journal.json', {
  import: 'default',
  eager: true,
});
const snapshots = import.meta.glob<Snapshot>('./fixtures/post-step/*/kit/meta/*_snapshot.json', {
  import: 'default',
  eager: true,
});
const kitSql = import.meta.glob<string>('./fixtures/post-step/*/kit/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const postSql = import.meta.glob<string>('./fixtures/post-step/*/post/*.sql', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const caseFiles = import.meta.glob<{ withoutRowid: string[] }>('./fixtures/post-step/*/case.json', {
  import: 'default',
  eager: true,
});

const cases = Object.keys(caseFiles)
  .map((file) => file.slice(ROOT.length).split('/')[0]!)
  .sort();

const namespace = (env as unknown as { POST_STEP_OBJECT: DurableObjectNamespace<PostStepObject> })
  .POST_STEP_OBJECT;

type Row = Record<string, SqlStorageValue>;

/** Reads a fixture file the glob loaded, failing when it is missing. */
function read<T>(files: Record<string, T>, file: string): T {
  const value = files[`${ROOT}${file}`];
  if (value === undefined) throw new Error(`missing fixture ${file}`);
  return value;
}

/** The case's journal, its snapshots in entry order and each entry's migration text from `post/` or `kit/`. */
function load(name: string, from: 'post' | 'kit') {
  const journal = read(journals, `${name}/kit/meta/_journal.json`);
  const texts = from === 'post' ? postSql : kitSql;
  return {
    journal,
    snapshots: journal.entries.map((e) =>
      read(snapshots, `${name}/kit/meta/${e.tag.split('_')[0]}_snapshot.json`),
    ),
    migrations: Object.fromEntries(
      journal.entries.map((e) => [
        `m${String(e.idx).padStart(4, '0')}`,
        read(texts, `${name}/${from}/${e.tag}.sql`),
      ]),
    ),
  };
}

/** Code-unit order: every name here is an ASCII identifier. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const q = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const unq = (name: string): string => name.replace(/^"|"$/g, '');

/** A table's tables-it-references, without itself. */
const parentsOf = (table: Table): string[] =>
  Object.values(table.foreignKeys)
    .map((fk) => fk.tableTo)
    .filter((to) => to !== table.name);

/** The tables in an order that puts each parent before its children. */
function parentsFirst(snapshot: Snapshot): Table[] {
  const out: Table[] = [];
  const seen = new Set<string>();
  const visit = (table: Table): void => {
    if (seen.has(table.name)) return;
    seen.add(table.name);
    for (const parent of parentsOf(table)) {
      const next = snapshot.tables[parent];
      if (next) visit(next);
    }
    out.push(table);
  };
  Object.values(snapshot.tables)
    .sort((a, b) => byCodeUnit(a.name, b.name))
    .forEach(visit);
  return out;
}

/** The value row `i` takes in a column: a key names its parent's row 1, which every table has. */
function valueFor(
  table: Table,
  column: Column,
  i: number,
  keys: Map<string, SqlStorageValue>,
): SqlStorageValue {
  const fk = Object.values(table.foreignKeys).find((k) => k.columnsFrom.includes(column.name));
  if (fk)
    return fk.tableTo === table.name
      ? valueFor(table, keyColumn(table), 1, keys)
      : keys.get(fk.tableTo)!;
  const type = column.type.toLowerCase();
  if (type.startsWith('int')) return i;
  if (type === 'real') return i + 0.5;
  return `${column.name}-${i}`;
}

function keyColumn(table: Table): Column {
  const key = Object.values(table.columns).find((c) => c.primaryKey);
  if (!key) throw new Error(`${table.name} has no single-column primary key`);
  return key;
}

const stored = (table: Table): Column[] =>
  Object.values(table.columns).filter((c) => c.generated === undefined);

/** A row for `table` as `valueFor` writes it. */
function rowFor(table: Table, i: number, keys: Map<string, SqlStorageValue>): Row {
  return Object.fromEntries(stored(table).map((c) => [c.name, valueFor(table, c, i, keys)]));
}

function insert(sql: SqlStorage, table: string, row: Row): void {
  const columns = Object.keys(row);
  sql.exec(
    `INSERT INTO ${q(table)} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...Object.values(row),
  );
}

/** Two rows in every table of the snapshot, parents first; returns them by table. */
function seed(sql: SqlStorage, snapshot: Snapshot): Map<string, Row[]> {
  const keys = new Map<string, SqlStorageValue>();
  const rows = new Map<string, Row[]>();
  for (const table of parentsFirst(snapshot)) {
    const written = [1, 2].map((i) => rowFor(table, i, keys));
    for (const row of written) insert(sql, table.name, row);
    keys.set(table.name, written[0]![keyColumn(table).name]!);
    rows.set(table.name, written);
  }
  return rows;
}

const userTables = (sql: SqlStorage, type: 'table' | 'view'): string[] =>
  sql
    .exec<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != '__drizzle_migrations' ORDER BY name`,
      type,
    )
    .toArray()
    .map((r) => r.name);

/** The schema the object holds, compared field by field with the snapshot. */
function expectSchema(
  sql: SqlStorage,
  snapshot: Snapshot,
  withoutRowid: readonly string[],
  label: string,
): void {
  expect(userTables(sql, 'table'), `${label}: tables`).toEqual(Object.keys(snapshot.tables).sort());
  expect(userTables(sql, 'view'), `${label}: views`).toEqual(Object.keys(snapshot.views).sort());
  for (const table of Object.values(snapshot.tables)) {
    const at = `${label}: ${table.name}`;
    const listed = sql
      .exec<{ strict: number; wr: number }>(
        `SELECT strict, wr FROM pragma_table_list WHERE name = ?`,
        table.name,
      )
      .one();
    expect(listed, at).toEqual({ strict: 1, wr: withoutRowid.includes(table.name) ? 1 : 0 });

    const columns = sql
      .exec<{ name: string; type: string; notnull: number; pk: number }>(
        `SELECT name, type, "notnull", pk FROM pragma_table_xinfo(?) ORDER BY cid`,
        table.name,
      )
      .toArray()
      .map((c) => ({
        name: c.name,
        type: c.type.toLowerCase(),
        notNull: c.notnull === 1,
        primaryKey: c.pk > 0,
      }));
    expect(columns, `${at}: columns`).toEqual(
      Object.values(table.columns).map((c) => ({
        name: c.name,
        type: c.type.toLowerCase(),
        notNull: c.notNull,
        primaryKey: c.primaryKey,
      })),
    );

    const keys = sql
      .exec<{ table: string; from: string; to: string; on_update: string; on_delete: string }>(
        `SELECT "table", "from", "to", on_update, on_delete FROM pragma_foreign_key_list(?)`,
        table.name,
      )
      .toArray()
      .map(
        (k) =>
          `${k.from} -> ${k.table}.${k.to} update ${k.on_update.toLowerCase()} delete ${k.on_delete.toLowerCase()}`,
      )
      .sort();
    expect(keys, `${at}: foreign keys`).toEqual(
      Object.values(table.foreignKeys)
        .map(
          (k) =>
            `${k.columnsFrom.join(',')} -> ${k.tableTo}.${k.columnsTo.join(',')} update ${k.onUpdate ?? 'no action'} delete ${k.onDelete ?? 'no action'}`,
        )
        .sort(),
    );

    const indexes = sql
      .exec<{ name: string; unique: number }>(
        `SELECT name, "unique" FROM pragma_index_list(?) WHERE origin = 'c' ORDER BY name`,
        table.name,
      )
      .toArray()
      .map((i) => ({ name: i.name, isUnique: i.unique === 1 }));
    expect(indexes, `${at}: indexes`).toEqual(
      Object.values(table.indexes)
        .map((i) => ({ name: i.name, isUnique: i.isUnique }))
        .sort((a, b) => byCodeUnit(a.name, b.name)),
    );

    const create = sql
      .exec<{ sql: string }>(`SELECT sql FROM sqlite_master WHERE name = ?`, table.name)
      .one().sql;
    for (const check of Object.values(table.checkConstraints)) {
      expect(create, `${at}: check ${check.name}`).toContain(`CONSTRAINT "${check.name}" CHECK`);
    }
  }
  expect(sql.exec('PRAGMA foreign_key_check').toArray(), `${label}: foreign_key_check`).toEqual([]);
}

/** Every row seeded before the last migration, under the tables and columns it renames, with its values. */
function expectRows(
  sql: SqlStorage,
  seeded: Map<string, Row[]>,
  previous: Snapshot | undefined,
  last: Snapshot,
  label: string,
): void {
  if (!previous) return;
  const renamedTable = new Map(
    Object.entries(last._meta.tables).map(([from, to]) => [unq(from), unq(to)]),
  );
  for (const [name, rows] of seeded) {
    const now = renamedTable.get(name) ?? name;
    const table = last.tables[now];
    if (!table) continue;
    const kept = stored(previous.tables[name]!).flatMap((c) => {
      const to = last._meta.columns[`"${now}"."${c.name}"`]?.split('.')[1];
      const column = to ? unq(to) : c.name;
      return table.columns[column] && table.columns[column].generated === undefined
        ? [[c.name, column] as const]
        : [];
    });
    const key = keyColumn(table).name;
    const actual = sql
      .exec<Row>(
        `SELECT ${kept.map(([, to]) => q(to)).join(', ')} FROM ${q(now)} ORDER BY ${q(key)}`,
      )
      .toArray();
    expect(actual, `${label}: rows of ${now}`).toEqual(
      rows.map((row) => Object.fromEntries(kept.map(([from, to]) => [to, row[from]]))),
    );
  }
}

/** An orphan row in each table with a key is refused. */
function expectOrphansRefused(sql: SqlStorage, last: Snapshot, label: string): void {
  for (const table of Object.values(last.tables)) {
    const fks = Object.values(table.foreignKeys);
    if (fks.length === 0) continue;
    const row = rowFor(table, 1000, new Map(fks.map((fk) => [fk.tableTo, 999])));
    for (const fk of fks) for (const c of fk.columnsFrom) row[c] = 999;
    expect(() => insert(sql, table.name, row), `${label}: orphan in ${table.name}`).toThrow(
      /FOREIGN KEY constraint failed/,
    );
  }
}

/** Applies the case's entries before its last, seeds, then applies the last; `check` runs after. */
async function applyCase(
  name: string,
  from: 'post' | 'kit',
  check: (
    sql: SqlStorage,
    seeded: Map<string, Row[]>,
    previous: Snapshot | undefined,
    last: Snapshot,
  ) => void,
): Promise<void> {
  const { journal, snapshots: snaps, migrations } = load(name, from);
  const stub = namespace.get(namespace.newUniqueId());
  await runInDurableObject(stub, async (_instance, state) => {
    const db = drizzle(state.storage);
    const before = { ...journal, entries: journal.entries.slice(0, -1) };
    await migrate(db, { journal: before, migrations });
    const previous = snaps.at(-2);
    const seeded = previous ? seed(state.storage.sql, previous) : new Map<string, Row[]>();
    await migrate(db, { journal, migrations });
    check(state.storage.sql, seeded, previous, snaps.at(-1)!);
  });
}

describe('the post-step output under an object', () => {
  it('has cases', () => {
    expect(cases.length).toBeGreaterThan(40);
  });

  it.each(cases)(
    '%s: matches its snapshot, keeps every row and enforces its keys',
    async (name) => {
      const { withoutRowid } = read(caseFiles, `${name}/case.json`);
      await applyCase(name, 'post', (sql, seeded, previous, last) => {
        expectSchema(sql, last, withoutRowid, name);
        expectRows(sql, seeded, previous, last, name);
        expectOrphansRefused(sql, last, name);
      });
    },
  );

  it('refuses a wrongly typed value in a rebuilt STRICT table', async () => {
    await applyCase('strict-rebuild', 'post', (sql) => {
      expect(() =>
        sql.exec(
          `INSERT INTO example__item (id, name, created_at) VALUES ('x', 'n', 'not a number')`,
        ),
      ).toThrow(/cannot store TEXT value in INTEGER column/);
    });
  });

  it("refuses a child's check violation after its parent's rebuild", async () => {
    await applyCase('child-check', 'post', (sql) => {
      expect(() => sql.exec(`INSERT INTO child (id, pid, v) VALUES (10, 1, -1)`)).toThrow(
        /CHECK constraint failed/,
      );
      expect(() => sql.exec(`INSERT INTO child (id, pid, v) VALUES (10, 1, 1)`)).toThrow(
        /UNIQUE constraint failed/,
      );
    });
  });

  it.each([
    ['cascade', 0],
    ['set-null', 2],
  ] as const)('an added key column under %s acts on a parent delete', async (action, count) => {
    await applyCase(`add-key-column-${action}`, 'post', (sql) => {
      sql.exec(`UPDATE child SET pid = 1`);
      sql.exec(`DELETE FROM parent WHERE id = 1`);
      const rows = sql.exec<{ pid: number | null }>(`SELECT pid FROM child`).toArray();
      expect(rows).toHaveLength(count);
      for (const row of rows) expect(row.pid).toBeNull();
    });
  });

  it('runs a trigger of several statements the last migration creates on a table it makes and rebuilds', async () => {
    await applyCase('trigger', 'post', (sql) => {
      sql.exec(`INSERT INTO member (id, pid, role) VALUES (1, 1, 'owner'), (2, 1, 'guest')`);
      expect(sql.exec(`SELECT id, members FROM parent ORDER BY id`).toArray()).toEqual([
        { id: 1, members: 3 },
        { id: 2, members: 2 },
      ]);
      expect(sql.exec(`SELECT line FROM log ORDER BY id`).toArray()).toEqual([
        { line: 'added; owner' },
        { line: 'added' },
      ]);
    });
  });

  it('keeps a value seeded in a column an earlier migration added, through a rewritten rebuild', async () => {
    await applyCase('added-column-then-rebuild', 'post', (sql, seeded) => {
      expect(seeded.get('parent')?.map((row) => row['x'])).toEqual(['x-1', 'x-2']);
      const parents = sql.exec<{ x: string }>(`SELECT x FROM parent ORDER BY id`).toArray();
      expect(parents.map((row) => row.x)).toEqual(['x-1', 'x-2']);
      expect(sql.exec<{ n: number }>(`SELECT count(*) AS n FROM child`).one().n).toBe(2);
    });
  });

  it("drizzle-kit's own X3 file empties the cascade child; the post-step's keeps it", async () => {
    await applyCase('key-added-first-x3', 'kit', (sql) => {
      expect(sql.exec<{ n: number }>(`SELECT count(*) AS n FROM child`).one().n).toBe(0);
    });
    await applyCase('key-added-first-x3', 'post', (sql) => {
      expect(sql.exec<{ n: number }>(`SELECT count(*) AS n FROM child`).one().n).toBe(2);
    });
  });
});
