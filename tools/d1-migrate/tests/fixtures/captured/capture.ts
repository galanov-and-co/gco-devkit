/**
 * Writes triggers.json and actions.json beside this file from the pinned drizzle-kit:
 *
 * - triggers.json: one migration per rebuild trigger in drizzle-kit 0.31.11's
 *   `sqliteCombineStatements`, alone, with a column added in the same run, and under a table
 *   rename with a column added. Each records the columns SQLite actually damages: the migration
 *   pair is applied to an in-memory database holding one row per table, and a column whose value
 *   becomes its own name was filled from an unknown double-quoted name.
 * - actions.json: the referenced-table fixtures' last step under each `ON DELETE` action.
 * - drizzle-kit.json: the drizzle-kit version that wrote them, which captured.unit.test.ts holds
 *   equal to the package's pin.
 *
 * Run from tools/d1-migrate after a drizzle-kit bump: `pnpm exec tsx tests/fixtures/captured/capture.ts`.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  ACTIONS,
  DRIZZLE_KIT,
  FIXTURES,
  NODE_MODULES,
  RENAME,
  cleanupDbs,
  makeDb,
  nextSecond,
  runUnderPty,
  type Db,
} from '../../helpers.js';

const HEADER = `import { sql } from 'drizzle-orm';
import { check, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

export const parent = sqliteTable('parent', { id: integer('id').primaryKey() });
`;
const BP = '--> statement-breakpoint';

/** A trigger: the `users` table's columns and extras before and after. */
interface Trigger {
  name: string;
  before: string;
  after: string;
  beforeExtras?: string;
  afterExtras?: string;
}

const ref = (onDelete: string): string => `pid: integer('pid').references(() => parent.id, { onDelete: '${onDelete}' })`;
const TRIGGERS: Trigger[] = [
  { name: 'set_type', before: "id: integer('id').primaryKey(), n: text('n')", after: "id: integer('id').primaryKey(), n: integer('n')" },
  { name: 'set_default', before: "id: integer('id').primaryKey(), n: text('n').default('a')", after: "id: integer('id').primaryKey(), n: text('n').default('b')" },
  { name: 'drop_default', before: "id: integer('id').primaryKey(), n: text('n').default('a')", after: "id: integer('id').primaryKey(), n: text('n')" },
  { name: 'set_notnull', before: "id: integer('id').primaryKey(), n: text('n')", after: "id: integer('id').primaryKey(), n: text('n').notNull()" },
  { name: 'drop_notnull', before: "id: integer('id').primaryKey(), n: text('n').notNull()", after: "id: integer('id').primaryKey(), n: text('n')" },
  { name: 'set_autoincrement', before: "id: integer('id').primaryKey(), n: text('n')", after: "id: integer('id').primaryKey({ autoIncrement: true }), n: text('n')" },
  { name: 'drop_autoincrement', before: "id: integer('id').primaryKey({ autoIncrement: true }), n: text('n')", after: "id: integer('id').primaryKey(), n: text('n')" },
  { name: 'set_pk', before: "id: integer('id'), n: text('n')", after: "id: integer('id').primaryKey(), n: text('n')" },
  { name: 'drop_pk', before: "id: integer('id').primaryKey(), n: text('n')", after: "id: integer('id'), n: text('n')" },
  {
    name: 'create_composite_pk',
    before: "a: integer('a'), b: integer('b'), n: text('n')",
    after: "a: integer('a'), b: integer('b'), n: text('n')",
    afterExtras: 'primaryKey({ columns: [t.a, t.b] })',
  },
  {
    name: 'alter_composite_pk',
    before: "a: integer('a'), b: integer('b'), c: integer('c'), n: text('n')",
    after: "a: integer('a'), b: integer('b'), c: integer('c'), n: text('n')",
    beforeExtras: 'primaryKey({ columns: [t.a, t.b] })',
    afterExtras: 'primaryKey({ columns: [t.a, t.b, t.c] })',
  },
  {
    name: 'delete_composite_pk',
    before: "a: integer('a'), b: integer('b'), n: text('n')",
    after: "a: integer('a'), b: integer('b'), n: text('n')",
    beforeExtras: 'primaryKey({ columns: [t.a, t.b] })',
  },
  {
    name: 'create_unique_constraint',
    before: "id: integer('id').primaryKey(), n: text('n')",
    after: "id: integer('id').primaryKey(), n: text('n')",
    afterExtras: "unique('users_n_uq').on(t.n)",
  },
  {
    name: 'delete_unique_constraint',
    before: "id: integer('id').primaryKey(), n: text('n')",
    after: "id: integer('id').primaryKey(), n: text('n')",
    beforeExtras: "unique('users_n_uq').on(t.n)",
  },
  {
    name: 'create_check_constraint',
    before: "id: integer('id').primaryKey(), n: text('n')",
    after: "id: integer('id').primaryKey(), n: text('n')",
    afterExtras: "check('users_n_check', sql`length(${t.n}) > 0`)",
  },
  {
    name: 'delete_check_constraint',
    before: "id: integer('id').primaryKey(), n: text('n')",
    after: "id: integer('id').primaryKey(), n: text('n')",
    beforeExtras: "check('users_n_check', sql`length(${t.n}) > 0`)",
  },
  { name: 'create_reference', before: "id: integer('id').primaryKey(), pid: integer('pid')", after: `id: integer('id').primaryKey(), ${ref('cascade')}` },
  { name: 'alter_reference', before: `id: integer('id').primaryKey(), ${ref('cascade')}`, after: `id: integer('id').primaryKey(), ${ref('set null')}` },
  { name: 'delete_reference', before: `id: integer('id').primaryKey(), ${ref('cascade')}`, after: "id: integer('id').primaryKey(), pid: integer('pid')" },
  { name: 'add_column_with_pk', before: "n: text('n')", after: "n: text('n'), id: integer('id').primaryKey()" },
];

type Variant = 'alone' | 'add' | 'renamed-add';
const VARIANTS: Variant[] = ['alone', 'add', 'renamed-add'];

function source(table: string, columns: string, extras?: string): string {
  const third = extras ? `, (t) => [${extras}]` : '';
  return `${HEADER}export const users = sqliteTable('${table}', { ${columns} }${third});\n`;
}

interface Captured {
  sql: string;
  previousSnapshot: unknown;
  newSnapshot: unknown;
  previousSql: string;
}

/** The parts of a snapshot the guard reads. */
function trim(snapshot: { tables: unknown; _meta: unknown }): unknown {
  return { tables: snapshot.tables, _meta: snapshot._meta };
}

async function drizzle(db: Db, schema: string, keys: string[]): Promise<void> {
  await nextSecond(db);
  writeFileSync(path.join(db.schemaDir(), 'schema.ts'), schema);
  const run = await runUnderPty(DRIZZLE_KIT, ['generate', '--config', './drizzle.config.ts'], db.schemaDir(), keys);
  if (run.code !== 0) throw new Error(run.output);
}

async function capture(first: string, second: string, keys: string[]): Promise<Captured> {
  const db = makeDb();
  await drizzle(db, first, []);
  await drizzle(db, second, keys);
  const dir = db.migrationsDir();
  const sqls = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const snaps = readdirSync(path.join(dir, 'meta')).filter((f) => f.endsWith('_snapshot.json')).sort();
  if (sqls.length !== 2 || snaps.length !== 2) throw new Error(`expected two migrations, got ${sqls.join(', ')}`);
  const read = (f: string): string => readFileSync(f, 'utf8');
  return {
    previousSql: read(path.join(dir, sqls[0] ?? '')),
    sql: read(path.join(dir, sqls[1] ?? '')),
    previousSnapshot: trim(JSON.parse(read(path.join(dir, 'meta', snaps[0] ?? ''))) as never),
    newSnapshot: trim(JSON.parse(read(path.join(dir, 'meta', snaps[1] ?? ''))) as never),
  };
}

interface SnapshotColumns {
  tables: Record<string, { columns: Record<string, { type: string }> }>;
}

/**
 * Applies both migrations to one row per table and names the columns whose value became their
 * name, or the error SQLite stops the migration with.
 */
function damaged(c: Captured): { table: string; column: string }[] | { fails: string } {
  // As D1 and the SQLite CLI read them: an unknown double-quoted name is a string.
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  for (const s of c.previousSql.split(BP)) db.exec(s);
  for (const [name, table] of Object.entries((c.previousSnapshot as SnapshotColumns).tables)) {
    const columns = Object.entries(table.columns);
    const values = columns.map(([, col]) => (col.type === 'integer' ? '1' : "'v'"));
    db.exec(`INSERT INTO "${name}" (${columns.map(([n]) => `"${n}"`).join(', ')}) VALUES (${values.join(', ')})`);
  }
  try {
    for (const s of c.sql.split(BP)) db.exec(s);
  } catch (error) {
    db.close();
    return { fails: (error as Error).message };
  }
  const out: { table: string; column: string }[] = [];
  for (const [name, table] of Object.entries((c.newSnapshot as SnapshotColumns).tables)) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[];
    if (rows.length !== 1) throw new Error(`${name}: ${rows.length} rows after the migration`);
    for (const column of Object.keys(table.columns)) {
      if (rows[0]?.[column] === column) out.push({ table: name, column });
    }
  }
  db.close();
  return out;
}

const triggers = [];
for (const t of TRIGGERS) {
  for (const variant of VARIANTS) {
    const table = variant === 'renamed-add' ? 'members' : 'users';
    const extra = variant === 'alone' ? '' : ", x: text('x')";
    const c = await capture(
      source('users', t.before, t.beforeExtras),
      source(table, t.after + extra, t.afterExtras),
      variant === 'renamed-add' ? [RENAME] : [],
    );
    const { previousSql, ...rest } = c;
    triggers.push({ trigger: t.name, variant, ...rest, damaged: damaged(c) });
    void previousSql;
    console.log(t.name, variant, JSON.stringify(triggers.at(-1)?.damaged));
  }
}
writeFileSync(path.join(import.meta.dirname, 'triggers.json'), `${JSON.stringify(triggers, null, 2)}\n`);

/** The referenced-table fixtures the integration lane runs under `cascade` only. */
const ACTION_FIXTURES = [
  'referenced',
  'self-referencing',
  'self-key',
  'child-rebuilt',
  'key-added-after-gk',
  'child-dropped-first-t1',
  'key-removed-first-kd',
  'key-removed-first-kdi',
  'dropped-still-referenced',
  'dropped-together',
];
const actions = [];
for (const fixture of ACTION_FIXTURES) {
  for (const action of ACTIONS) {
    const step = (n: number): string => readFileSync(path.join(FIXTURES, fixture, `${n}.ts`), 'utf8').replaceAll('__A__', action);
    const { previousSql, ...rest } = await capture(step(1), step(2), []);
    void previousSql;
    actions.push({ fixture, action, ...rest });
    console.log(fixture, action);
  }
}
writeFileSync(path.join(import.meta.dirname, 'actions.json'), `${JSON.stringify(actions, null, 2)}\n`);
const { version } = JSON.parse(readFileSync(path.join(NODE_MODULES, 'drizzle-kit', 'package.json'), 'utf8')) as {
  version: string;
};
writeFileSync(path.join(import.meta.dirname, 'drizzle-kit.json'), `${JSON.stringify({ version }, null, 2)}\n`);
cleanupDbs();
