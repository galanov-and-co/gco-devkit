// The object post-step: `pnpm db:generate` runs it on each migration drizzle-kit writes for an object class, before
// anything applies it. drizzle-kit 0.31 writes SQLite migrations for D1; in an object they need four changes:
//   - `STRICT` on every `CREATE TABLE`, drizzle-kit's `__new_` rebuilds included, and `WITHOUT ROWID` on the tables
//     the class's drizzle config lists in `withoutRowid`; a column type `STRICT` refuses (drizzle's `numeric`, a
//     custom type, `text(20)`) is refused here, naming the table and column.
//   - The `PRAGMA foreign_keys` pair is dropped: an object's migrator runs in one transaction, where it does nothing.
//   - A rebuild of a table a foreign key references is rewritten. As drizzle-kit writes it, its `DROP TABLE` deletes
//     the referencing rows under `cascade`, nulls their key under `set null` and fails under `no action`, since an
//     object keeps foreign keys on. The rewrite rebuilds every table that references a rebuilt table too, its
//     `CREATE TABLE` from the migration's snapshot with each key naming the `__new_` table, fills the new tables
//     parents first, drops the old ones leaves first, then renames them and creates their indexes.
//   - A dropped table a surviving table referenced is dropped after the rebuild that removes the reference, and an
//     `ADD` of a key column gains the snapshot's `ON UPDATE` / `ON DELETE` actions, which drizzle-kit leaves out.
// drizzle-kit does not know triggers, so a person writes one by hand, in a migration of its own:
//   pnpm exec drizzle-kit generate --custom --name <name> --config drizzle/<Class>.config.ts
// starts the file, and `pnpm db:generate`, run once the trigger is in it, finishes it. The trigger is kept as written:
// each `DROP TRIGGER` goes before the other statements and each `CREATE TRIGGER` after them. Three things are refused:
//   - a trigger that uses `ROLLBACK`, which breaks the object;
//   - a later rebuild of a table the trigger names, which drops the trigger or fails under it;
//   - a later drop of such a table while the trigger stays, which fails the trigger's writes and every later rebuild.
// What it cannot rewrite it refuses, naming the tables, so `db:generate` puts the class's directory back as it was.
// Each migration is processed once: the first line of its `.sql` carries MARK, and a marked file is never read again.
import { checkFills, splitStatements } from '@galanov-and-co/d1-migrate/rebuild-guard';
import { generateSQLiteMigration } from 'drizzle-kit/api';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The first line of every `.sql` the post-step wrote. Never written into a snapshot, which drizzle-kit checks. */
export const MARK = '-- gco:object-post-step v1';

const BREAKPOINT = '--> statement-breakpoint';
const NEW = '__new_';
/** The column types a `STRICT` table accepts. */
const STRICT_TYPES = new Set(['int', 'integer', 'real', 'text', 'blob', 'any']);
const SPLIT = 'Split the change across two db:generate runs, as storage.md says.';

/** A refusal: `lines` name what is refused and how to change the schema; nothing of the class is kept. */
export class PostStepRefusal extends Error {
  /** @param {string[]} lines */
  constructor(lines) {
    super(lines.join('\n'));
    this.name = 'PostStepRefusal';
    this.lines = lines;
  }
}

/** @param {string} name */
const bt = (name) => `\`${name.replaceAll('`', '``')}\``;
/** @param {string} name */
const fold = (name) => name.toLowerCase();
/** @param {string} quoted a `"name"` or `` `name` `` */
const unquote = (quoted) => {
  const q = quoted[0];
  return q === '"' || q === '`' ? quoted.slice(1, -1).replaceAll(`${q}${q}`, q) : quoted;
};
const IDENT = '(`(?:[^`]|``)+`|"(?:[^"]|"")+")';
const IDENT_OR_BARE = '(`(?:[^`]|``)+`|"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)';

/**
 * @typedef {{ kind: 'pragma' } | { kind: 'createTable', table: string } | { kind: 'insert', table: string, from: string, columns: string[] }
 *   | { kind: 'dropTable', table: string } | { kind: 'renameTable', table: string, to: string }
 *   | { kind: 'createIndex', table: string } | { kind: 'createView' } | { kind: 'addColumn', table: string, column: string }
 *   | { kind: 'other' }} Kind
 * @typedef {{ text: string } & Kind} Statement
 */

/** @param {string} list */
function identList(list) {
  return [...list.matchAll(new RegExp(IDENT, 'g'))].map((m) => unquote(m[1] ?? ''));
}

/** @param {string} raw @returns {Statement} */
export function classify(raw) {
  const text = raw.trim().replace(/;\s*$/, '').trim();
  /** @type {[RegExp, (m: RegExpExecArray) => Kind][]} */
  const shapes = [
    [/^PRAGMA\s+foreign_keys\s*=\s*(ON|OFF)$/i, () => ({ kind: 'pragma' })],
    [
      new RegExp(`^CREATE\\s+TABLE\\s+${IDENT}\\s*\\(`, 'i'),
      (m) => ({ kind: 'createTable', table: unquote(m[1] ?? '') }),
    ],
    [
      new RegExp(
        `^INSERT\\s+INTO\\s+${IDENT}\\s*\\(([^)]*)\\)\\s*SELECT\\s+([\\s\\S]*?)\\s+FROM\\s+${IDENT}$`,
        'i',
      ),
      (m) => ({
        kind: 'insert',
        table: unquote(m[1] ?? ''),
        columns: identList(m[2] ?? ''),
        from: unquote(m[4] ?? ''),
      }),
    ],
    [
      new RegExp(`^DROP\\s+TABLE\\s+${IDENT}$`, 'i'),
      (m) => ({ kind: 'dropTable', table: unquote(m[1] ?? '') }),
    ],
    [
      new RegExp(`^ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+TO\\s+${IDENT}$`, 'i'),
      (m) => ({ kind: 'renameTable', table: unquote(m[1] ?? ''), to: unquote(m[2] ?? '') }),
    ],
    [
      new RegExp(`^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+${IDENT}\\s+ON\\s+${IDENT}`, 'i'),
      (m) => ({ kind: 'createIndex', table: unquote(m[2] ?? '') }),
    ],
    [/^CREATE\s+VIEW\s/i, () => ({ kind: 'createView' })],
    [
      new RegExp(`^ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}`, 'i'),
      (m) => ({ kind: 'addColumn', table: unquote(m[1] ?? ''), column: unquote(m[2] ?? '') }),
    ],
  ];
  for (const [re, build] of shapes) {
    const m = re.exec(text);
    if (m) return { text, ...build(m) };
  }
  return { text, kind: 'other' };
}

/**
 * @typedef {{ columnsFrom: string[], tableTo: string, columnsTo: string[], onDelete?: string, onUpdate?: string }} ForeignKey
 * @typedef {{ name: string, columns: Record<string, { name: string, type: string, primaryKey?: boolean, autoincrement?: boolean, generated?: unknown }>,
 *   foreignKeys?: Record<string, ForeignKey>, compositePrimaryKeys?: Record<string, { columns: string[] }> }} Table
 * @typedef {{ tables: Record<string, Table>, views?: Record<string, { definition?: string }>, _meta?: { tables?: Record<string, string> } }} Snapshot
 */

/** @param {Table} table @returns {ForeignKey[]} */
const keysOf = (table) => Object.values(table.foreignKeys ?? {});

/** The table renames drizzle-kit recorded in the new snapshot, old name to new. @param {Snapshot} next */
function tableRenames(next) {
  /** @type {Map<string, string>} */
  const renames = new Map();
  for (const [from, to] of Object.entries(next._meta?.tables ?? {}))
    renames.set(unquote(from), unquote(to));
  return renames;
}

/**
 * The previous snapshot's tables, keys and views under the migration's new table names: drizzle-kit runs a table
 * rename before every other statement.
 * @param {Snapshot | null} previous @param {Map<string, string>} renames
 * @returns {{ tables: Map<string, Table>, views: [string, string][] }}
 */
function renamedPrevious(previous, renames) {
  const to = (/** @type {string} */ name) => renames.get(name) ?? name;
  /** @type {Map<string, Table>} */
  const tables = new Map();
  for (const [name, table] of Object.entries(previous?.tables ?? {})) {
    const foreignKeys = Object.fromEntries(
      Object.entries(table.foreignKeys ?? {}).map(([k, fk]) => [
        k,
        { ...fk, tableTo: to(fk.tableTo) },
      ]),
    );
    tables.set(to(name), { ...table, name: to(name), foreignKeys });
  }
  const views = Object.entries(previous?.views ?? {}).map(
    ([name, view]) => /** @type {[string, string]} */ ([name, view.definition ?? '']),
  );
  return { tables, views };
}

/** Every key edge child -> parent of a set of tables, self-references left out. @param {Iterable<Table>} tables */
function edges(tables) {
  /** @type {[string, string][]} */
  const out = [];
  for (const table of tables) {
    for (const fk of keysOf(table))
      if (fk.tableTo !== table.name) out.push([table.name, fk.tableTo]);
  }
  return out;
}

/**
 * The tables of `set` in an order where each comes after every table it references (`parentsFirst`) or before
 * (leaves first otherwise), ties in name order.
 * @param {string[]} set @param {[string, string][]} keyEdges @param {boolean} parentsFirst
 */
function ordered(set, keyEdges, parentsFirst) {
  const inSet = new Set(set);
  const before = new Map(set.map((t) => [t, new Set()]));
  for (const [child, parent] of keyEdges) {
    if (!inSet.has(child) || !inSet.has(parent) || child === parent) continue;
    if (parentsFirst) before.get(child)?.add(parent);
    else before.get(parent)?.add(child);
  }
  const out = [];
  const done = new Set();
  while (out.length < set.length) {
    const next = [...set]
      .sort()
      .find((t) => !done.has(t) && [...(before.get(t) ?? [])].every((d) => done.has(d)));
    if (next === undefined) break;
    out.push(next);
    done.add(next);
  }
  return out;
}

/** The strongly connected groups of two or more tables among the key edges. @param {[string, string][]} keyEdges */
function cycles(keyEdges) {
  const nodes = [...new Set(keyEdges.flat())].sort();
  const reach = (/** @type {string} */ from) => {
    const seen = new Set([from]);
    const stack = [from];
    while (stack.length > 0) {
      const n = stack.pop();
      for (const [c, p] of keyEdges) if (c === n && !seen.has(p)) (seen.add(p), stack.push(p));
    }
    return seen;
  };
  const reachable = new Map(nodes.map((n) => [n, reach(n)]));
  const groups = [];
  const placed = new Set();
  for (const n of nodes) {
    if (placed.has(n)) continue;
    const group = nodes.filter((m) => reachable.get(n)?.has(m) && reachable.get(m)?.has(n));
    group.forEach((m) => placed.add(m));
    if (group.length > 1) groups.push(group);
  }
  return groups;
}

/** @param {Table} table */
function primaryKey(table) {
  const composite = Object.values(table.compositePrimaryKeys ?? {})[0];
  if (composite) return [...composite.columns];
  return Object.values(table.columns)
    .filter((c) => c.primaryKey)
    .map((c) => c.name);
}

/** @param {Table | undefined} table */
const generatedColumns = (table) =>
  new Set(
    Object.values(table?.columns ?? {})
      .filter((c) => c.generated !== undefined)
      .map((c) => c.name),
  );

/** Whether a view's definition reads a table, by its quoted or bare name. @param {string} definition @param {string} table */
function readsTable(definition, table) {
  const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    `(["\`]${escaped}["\`]|(^|[^A-Za-z0-9_$])${escaped}($|[^A-Za-z0-9_$]))`,
    'i',
  ).test(definition);
}

/** @param {string} text the statement with no trailing `;` @param {boolean} withoutRowid */
function withOptions(text, withoutRowid) {
  const close = text.lastIndexOf(')');
  return `${text.slice(0, close + 1)} ${withoutRowid ? 'WITHOUT ROWID, STRICT' : 'STRICT'}${text.slice(close + 1)}`;
}

/** @param {string} table @param {string} from @param {string[]} columns */
const fillStatement = (table, from, columns) => {
  const list = columns.map(bt).join(', ');
  return `INSERT INTO ${bt(table)}(${list}) SELECT ${list} FROM ${bt(from)}`;
};

/** The `CREATE TABLE` and `CREATE INDEX` statements drizzle-kit writes for a snapshot's tables, by table. @param {Snapshot} next */
async function snapshotStatements(next) {
  const empty = {
    ...next,
    id: '00000000-0000-0000-0000-000000000000',
    prevId: '00000000-0000-0000-0000-000000000000',
    tables: {},
    views: {},
    enums: {},
    _meta: { schemas: {}, tables: {}, columns: {} },
    internal: { indexes: {} },
  };
  const statements = await generateSQLiteMigration(
    /** @type {never} */ (empty),
    /** @type {never} */ ({ ...next, views: {} }),
  );
  /** @type {Map<string, string>} */
  const creates = new Map();
  /** @type {Map<string, string[]>} */
  const indexes = new Map();
  for (const raw of statements) {
    const s = classify(raw);
    if (s.kind === 'createTable') creates.set(s.table, s.text);
    else if (s.kind === 'createIndex')
      indexes.set(s.table, [...(indexes.get(s.table) ?? []), s.text]);
  }
  return { creates, indexes };
}

/** The breakpoint, a quoted name or string, a comment, a word, or any other character. */
const TOKEN = new RegExp(
  `${BREAKPOINT}|'(?:[^']|'')*'|${IDENT}|\\[[^\\]]*\\]|--[^\\n]*|/\\*[\\s\\S]*?\\*/|\\w+|\\S`,
  'g',
);

/**
 * A `CREATE TRIGGER` or `DROP TRIGGER`: the trigger's name, its text with the comments before it, and its words in
 * upper case, a quoted name or string being one word with its quotes.
 * @typedef {{ name: string, text: string, words: string[] }} TriggerStatement
 */

/**
 * Takes the trigger statements out of a migration, since d1-migrate's check reads every `;` as a statement's end. A
 * trigger's body holds more of them, and ends at an `END` right after one.
 * @param {string} sql
 * @returns {{ sql: string, drops: TriggerStatement[], creates: TriggerStatement[] }} the rest of the migration, and the triggers
 */
function takeTriggers(sql) {
  let rest = '';
  /** @type {{ drops: TriggerStatement[], creates: TriggerStatement[] }} */
  const taken = { drops: [], creates: [] };
  /** The statement being read: where it starts, where its last token ends, and its tokens but the comments. */
  let start = 0;
  let end = 0;
  /** @type {string[]} */
  let tokens = [];
  const close = (/** @type {string} */ by, /** @type {number} */ at) => {
    const next = at + by.length;
    const words = tokens.map((token) => token.toUpperCase());
    const kind = words[1] === 'TRIGGER' ? words[0] : undefined;
    if (kind === 'CREATE' && words.slice(-2).join(' ') !== '; END') {
      if (by === ';') return false;
      const line = sql.slice(start).trim().split('\n', 1)[0];
      throw new PostStepRefusal([`a trigger's body does not end with \`; END\`: ${line}`]);
    }
    if (kind === 'CREATE' || kind === 'DROP') {
      const name = unquote(tokens[words[2] === 'IF' ? words.indexOf('EXISTS') + 1 : 2] ?? '');
      const statement = { name, text: sql.slice(start, end).trim(), words };
      taken[kind === 'CREATE' ? 'creates' : 'drops'].push(statement);
      rest += by === BREAKPOINT ? by : '';
    } else rest += sql.slice(start, next);
    start = next;
    tokens = [];
    return true;
  };
  for (const { 0: token, index } of sql.matchAll(TOKEN)) {
    if ((token === ';' || token === BREAKPOINT) && close(token, index)) continue;
    if (token.startsWith('--') || token.startsWith('/*')) continue;
    tokens.push(token);
    end = index + token.length;
  }
  close('', sql.length);
  return { sql: rest, ...taken };
}

/**
 * A trigger the class's objects hold: every table its text names, and the table or view it is `on`, left out when the
 * snapshots lack it.
 * @typedef {{ name: string, on?: string, tables: string[] }} Trigger
 */

/**
 * The triggers a migration's `DROP TRIGGER`s leave, under its table renames.
 * @param {Trigger[]} triggers @param {TriggerStatement[]} drops @param {Snapshot} next
 * @returns {Trigger[]}
 */
function keptTriggers(triggers, drops, next) {
  const renames = tableRenames(next);
  const renamed = (/** @type {string} */ table) => renames.get(table) ?? table;
  const dropped = new Set(drops.map((d) => fold(d.name)));
  return triggers
    .filter((t) => !dropped.has(fold(t.name)))
    .map((t) => ({ ...t, on: t.on && renamed(t.on), tables: t.tables.map(renamed) }));
}

/**
 * The triggers after a migration, from those before it. A dropped table takes its own with it.
 * @param {Trigger[]} triggers @param {string} sql @param {Snapshot} next
 * @returns {Trigger[]}
 */
function triggersAfter(triggers, sql, next) {
  const { drops, creates } = takeTriggers(sql);
  const names = [...Object.keys(next.tables), ...Object.keys(next.views ?? {})];
  const kept = keptTriggers(triggers, drops, next);
  const created = creates.map(({ name, text, words }) => {
    const on = fold(unquote(words[words.indexOf('ON') + 1] ?? ''));
    return {
      name,
      on: names.find((n) => fold(n) === on),
      tables: names.filter((n) => readsTable(text, n)),
    };
  });
  return [...kept.filter((t) => t.on === undefined || names.includes(t.on)), ...created];
}

/**
 * @typedef {{ sql: string, breakpoints: boolean, previousSnapshot: Snapshot | null, newSnapshot: Snapshot,
 *   withoutRowid?: string[], triggers?: Trigger[] }} MigrationInput `triggers`: those the earlier migrations left
 */

/** drizzle-kit's file, read by d1-migrate's fill check before anything is rewritten. @param {MigrationInput} input */
function fillCheck(input) {
  const result = checkFills({
    sql: input.sql,
    breakpoints: input.breakpoints,
    previousSnapshot: /** @type {never} */ (input.previousSnapshot),
    newSnapshot: /** @type {never} */ (input.newSnapshot),
  });
  if (result.unrecognised !== undefined) {
    return [
      `a migration this step cannot read: ${result.unrecognised}`,
      'Open an issue on galanov-and-co/gco-devkit with this message.',
    ];
  }
  const lines = [];
  for (const fill of result.fills) {
    lines.push(
      `\`${fill.table}\` is rebuilt and fills \`${fill.column}\`, which it lacks before this migration`,
    );
  }
  for (const index of result.indexes) {
    lines.push(
      `\`${index.table}\` is rebuilt after \`CREATE INDEX ${index.index}\`, and the rebuild drops that index`,
    );
  }
  return lines.length > 0 ? [...lines, SPLIT] : [];
}

/** Every column type `STRICT` refuses, and every listed table `WITHOUT ROWID` cannot take. @param {MigrationInput} input */
function typeCheck(input) {
  const lines = [];
  for (const table of Object.values(input.newSnapshot.tables)) {
    for (const column of Object.values(table.columns)) {
      if (!STRICT_TYPES.has(fold(column.type))) {
        lines.push(
          `\`${table.name}\`.\`${column.name}\` has type \`${column.type}\`, which a STRICT table refuses: use integer, real, text or blob`,
        );
      }
    }
  }
  for (const name of input.withoutRowid ?? []) {
    const table = input.newSnapshot.tables[name];
    if (!table)
      lines.push(`the config's withoutRowid lists \`${name}\`, which is no table of this class`);
    else if (primaryKey(table).length === 0)
      lines.push(`\`${name}\` is listed WITHOUT ROWID but has no primary key`);
    else if (Object.values(table.columns).some((c) => c.autoincrement)) {
      lines.push(`\`${name}\` is listed WITHOUT ROWID but has an autoincrement key`);
    }
  }
  return lines;
}

/**
 * The replay: the migration as written, over the previous snapshot's tables and keys under their own names, each
 * `CREATE TABLE` adding its keys and each `RENAME TO` carrying the keys that name the table, as SQLite rewrites them.
 * Returns the drops that run while another table present references the dropped one.
 * @param {Statement[]} statements @param {Snapshot | null} previous
 */
export function replayDrops(statements, previous) {
  /** @type {Map<string, { name: string, keys: Set<string> }>} */
  const tables = new Map();
  for (const [name, table] of Object.entries(previous?.tables ?? {})) {
    tables.set(fold(name), { name, keys: new Set(keysOf(table).map((fk) => fold(fk.tableTo))) });
  }
  const refs = (/** @type {string} */ text) =>
    [...text.matchAll(new RegExp(`REFERENCES\\s+${IDENT_OR_BARE}\\s*\\(`, 'gi'))].map((m) =>
      fold(unquote(m[1] ?? '')),
    );
  const lines = [];
  for (const s of statements) {
    if (s.kind === 'createTable')
      tables.set(fold(s.table), { name: s.table, keys: new Set(refs(s.text)) });
    else if (s.kind === 'addColumn')
      refs(s.text).forEach((r) => tables.get(fold(s.table))?.keys.add(r));
    else if (s.kind === 'renameTable') {
      const [from, to] = [fold(s.table), fold(s.to)];
      const moved = tables.get(from);
      tables.delete(from);
      if (moved) tables.set(to, { name: s.to, keys: moved.keys });
      for (const t of tables.values()) if (t.keys.delete(from)) t.keys.add(to);
    } else if (s.kind === 'dropTable') {
      const dropped = fold(s.table);
      const holders = [...tables]
        .filter(([name, t]) => name !== dropped && t.keys.has(dropped))
        .map(([, t]) => t.name);
      if (holders.length > 0) {
        lines.push(
          `\`${s.table}\` is dropped while ${holders.map((h) => `\`${h}\``).join(', ')} references it, which in an object deletes, nulls or fails on those rows`,
        );
      }
      tables.delete(dropped);
    }
  }
  return lines;
}

/**
 * The post-step on one migration as drizzle-kit wrote it: returns the `.sql` to write, MARK its first line, or throws
 * a PostStepRefusal.
 * @param {MigrationInput} input
 * @returns {Promise<string>}
 */
export async function postStepMigration(input) {
  const { sql, drops, creates } = takeTriggers(input.sql);
  const refused = [...fillCheck({ ...input, sql })];
  if (refused.length > 0) throw new PostStepRefusal(refused);
  refused.push(...typeCheck(input));
  for (const { name, words } of creates) {
    if (words.includes('ROLLBACK')) {
      refused.push(
        `the trigger \`${name}\` uses ROLLBACK, which breaks the object: use ABORT, as in RAISE(ABORT, …), which undoes the statement and throws`,
      );
    }
  }

  const next = input.newSnapshot;
  const statements = splitStatements(sql, input.breakpoints).map(classify);
  const renames = tableRenames(next);
  const prev = renamedPrevious(input.previousSnapshot, renames);
  const nextTables = new Map(Object.entries(next.tables));

  // drizzle-kit's rebuild blocks: CREATE TABLE __new_<t>, INSERT, DROP TABLE <t>, RENAME TO <t> (the fill check read
  // their shape), each with the CREATE INDEX statements on <t> after it.
  /** @type {Map<string, { at: number[], fill: string[] }>} */
  const blocks = new Map();
  statements.forEach((s, i) => {
    if (s.kind !== 'createTable' || !s.table.startsWith(NEW)) return;
    const table = s.table.slice(NEW.length);
    const insert = statements[i + 1];
    const at = [i, i + 1, i + 2, i + 3];
    statements.forEach((t, j) => {
      if (j > i + 3 && t.kind === 'createIndex' && fold(t.table) === fold(table)) at.push(j);
    });
    blocks.set(table, { at, fill: insert?.kind === 'insert' ? insert.columns : [] });
  });
  const rebuiltByKit = new Set(blocks.keys());

  // The rewrite's tables: each drizzle-kit rebuild of a table a key references, in either snapshot, and every table
  // that references one of them in the new snapshot, transitively.
  const referenced = new Set(
    [...prev.tables.values(), ...nextTables.values()].flatMap((t) =>
      keysOf(t).map((fk) => fk.tableTo),
    ),
  );
  const rewrite = new Set([...rebuiltByKit].filter((t) => referenced.has(t)));
  for (let grew = rewrite.size > 0; grew;) {
    grew = false;
    for (const table of nextTables.values()) {
      if (!rewrite.has(table.name) && keysOf(table).some((fk) => rewrite.has(fk.tableTo))) {
        rewrite.add(table.name);
        grew = true;
      }
    }
  }
  const bothEdges = [...edges(prev.tables.values()), ...edges(nextTables.values())];

  const kept = keptTriggers(input.triggers ?? [], drops, next);
  for (const table of new Set([...rebuiltByKit, ...rewrite])) {
    for (const trigger of kept.filter((t) => t.tables.includes(table))) {
      refused.push(
        `\`${table}\` is rebuilt while the trigger \`${trigger.name}\` names it, and the rebuild drops the trigger or fails under it: drop the trigger in a migration of its own first, and create it again in one after the rebuild`,
      );
    }
    for (const [view, definition] of prev.views) {
      const old = [...renames].find(([, to]) => to === table)?.[0];
      if (readsTable(definition, table) || (old !== undefined && readsTable(definition, old))) {
        refused.push(
          `\`${table}\` is rebuilt while the view \`${view}\` reads it, and the rebuild's rename fails under a view: remove the view in one db:generate run and add it back after the rebuild in the next`,
        );
      }
    }
  }
  const present = new Set([...nextTables.keys(), ...Object.keys(next.views ?? {})]);
  for (const trigger of kept.filter((t) => t.on === undefined || present.has(t.on))) {
    for (const table of trigger.tables.filter((t) => !present.has(t))) {
      refused.push(
        `\`${table}\` is dropped while the trigger \`${trigger.name}\` names it, and every write the trigger runs on then fails: drop the trigger in a migration of its own first`,
      );
    }
  }
  if (rewrite.size > 0) {
    for (const group of cycles(bothEdges)) {
      if (group.some((t) => rewrite.has(t))) {
        refused.push(
          `${group.map((t) => `\`${t}\``).join(', ')} reference each other, so a rebuild of one cannot keep their rows`,
        );
      }
    }
    for (const table of [...prev.tables.values(), ...nextTables.values()]) {
      for (const fk of keysOf(table)) {
        const parent = nextTables.get(fk.tableTo);
        if (!rewrite.has(fk.tableTo) || !parent) continue;
        if (
          JSON.stringify([...fk.columnsTo].sort()) !== JSON.stringify(primaryKey(parent).sort())
        ) {
          const line = `\`${table.name}\` references \`${fk.tableTo}\`(${fk.columnsTo.join(', ')}), not its primary key, so a rebuild of \`${fk.tableTo}\` cannot keep its rows`;
          if (!refused.includes(line)) refused.push(line);
        }
      }
    }
  }

  // Dropped tables: leaves first by the previous snapshot's keys. One a surviving table references, directly or
  // through other dropped tables, is dropped after every rebuild.
  const plainDrops = statements.filter(
    (s, i) => s.kind === 'dropTable' && ![...blocks.values()].some((b) => b.at.includes(i)),
  );
  const dropped = new Set(plainDrops.map((s) => (s.kind === 'dropTable' ? s.table : '')));
  const late = new Set();
  const prevEdges = edges(prev.tables.values());
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of prevEdges) {
      if (dropped.has(parent) && !late.has(parent) && (nextTables.has(child) || late.has(child))) {
        late.add(parent);
        grew = true;
      }
    }
  }
  for (const table of late) {
    for (const fk of keysOf(prev.tables.get(table) ?? /** @type {Table} */ ({ columns: {} }))) {
      if (rebuiltByKit.has(fk.tableTo) || rewrite.has(fk.tableTo)) {
        refused.push(
          `\`${table}\` is dropped while a surviving table references it, and it references \`${fk.tableTo}\`, which this migration rebuilds: remove the reference to \`${table}\` in one db:generate run and drop \`${table}\` in the next`,
        );
      }
    }
  }
  if (refused.length > 0) throw new PostStepRefusal(refused);

  const dropOrder = ordered([...dropped], prevEdges, false);
  const early = dropOrder.filter((t) => !late.has(t)).map((t) => classify(`DROP TABLE ${bt(t)}`));
  const lateDrops = dropOrder
    .filter((t) => late.has(t))
    .map((t) => classify(`DROP TABLE ${bt(t)}`));

  // Everything drizzle-kit wrote, in its order, but the PRAGMA pair, the blocks the rewrite replaces, the plain drops
  // (the early ones go where the first stood) and the views, which go last.
  const removed = new Set([...rewrite].flatMap((t) => blocks.get(t)?.at ?? []));
  /** @type {Statement[]} */
  const out = [];
  const views = [];
  let earlyPlaced = false;
  statements.forEach((s, i) => {
    if (s.kind === 'pragma' || removed.has(i)) return;
    if (s.kind === 'createView') views.push(s);
    else if (plainDrops.includes(s)) {
      if (!earlyPlaced) out.push(...early);
      earlyPlaced = true;
    } else out.push(s);
  });

  if (rewrite.size > 0) {
    const { creates, indexes } = await snapshotStatements(next);
    const tables = [...rewrite];
    const nextEdges = edges(nextTables.values());
    const fillOrder = ordered(tables, nextEdges, true);
    for (const table of fillOrder) {
      let create = creates.get(table) ?? '';
      create = create.replace(
        new RegExp(`^CREATE\\s+TABLE\\s+${IDENT}`, 'i'),
        `CREATE TABLE ${bt(NEW + table)}`,
      );
      create = create.replace(new RegExp(`REFERENCES\\s+${IDENT}\\s*\\(`, 'g'), (whole, quoted) =>
        rewrite.has(unquote(quoted)) ? `REFERENCES ${bt(NEW + unquote(quoted))}(` : whole,
      );
      create = create.replaceAll(`"${table}".`, `"${NEW}${table}".`);
      const generated = generatedColumns(nextTables.get(table));
      const columns = (
        blocks.get(table)?.fill ?? Object.keys(nextTables.get(table)?.columns ?? {})
      ).filter((c) => !generated.has(c));
      out.push(classify(create), classify(fillStatement(NEW + table, table, columns)));
    }
    for (const table of ordered(tables, bothEdges, false))
      out.push(classify(`DROP TABLE ${bt(table)}`));
    for (const table of fillOrder)
      out.push(classify(`ALTER TABLE ${bt(NEW + table)} RENAME TO ${bt(table)}`));
    for (const table of fillOrder) out.push(...(indexes.get(table) ?? []).map(classify));
  }
  out.push(...lateDrops, ...views);

  const listed = new Set(input.withoutRowid ?? []);
  const written = out.map((s) => {
    if (s.kind === 'createTable') {
      const base = s.table.startsWith(NEW) ? s.table.slice(NEW.length) : s.table;
      return { ...s, text: withOptions(s.text, listed.has(base)) };
    }
    if (s.kind === 'insert') {
      const base = s.table.startsWith(NEW) ? s.table.slice(NEW.length) : s.table;
      const generated = generatedColumns(nextTables.get(base));
      return {
        ...s,
        text: fillStatement(
          s.table,
          s.from,
          s.columns.filter((c) => !generated.has(c)),
        ),
      };
    }
    if (
      s.kind === 'addColumn' &&
      /\bREFERENCES\b/i.test(s.text) &&
      !/\bON\s+DELETE\b/i.test(s.text)
    ) {
      const fk = keysOf(nextTables.get(s.table) ?? /** @type {Table} */ ({ columns: {} })).find(
        (k) => k.columnsFrom.length === 1 && k.columnsFrom[0] === s.column,
      );
      if (fk)
        return {
          ...s,
          text: `${s.text} ON UPDATE ${fk.onUpdate ?? 'no action'} ON DELETE ${fk.onDelete ?? 'no action'}`,
        };
    }
    return s;
  });

  const replay = replayDrops(written, input.previousSnapshot);
  if (replay.length > 0) throw new PostStepRefusal(replay);

  const body = [...drops, ...written, ...creates]
    .map((s) => `${s.text};`)
    .join(input.breakpoints ? `${BREAKPOINT}\n` : '\n');
  return `${MARK}\n${body}\n`;
}

/**
 * @typedef {{ idx: number, tag: string, breakpoints?: boolean }} JournalEntry
 * @typedef {{ dir: string, withoutRowid?: string[], label?: string }} ClassInput
 */

/** The snapshot drizzle-kit names a journal entry's: its tag up to the first `_`. @param {string} tag */
export const snapshotName = (tag) => `${tag.split('_')[0]}_snapshot.json`;

/** Whether a `.sql` text carries the post-step's mark. @param {string} text */
export const isMarked = (text) => text.split('\n', 1)[0] === MARK;

/**
 * The post-step on one class's migrations directory: every journal entry whose `.sql` is not marked, in journal
 * order, is processed and written. Returns the tags written. On a refusal it writes nothing and throws.
 * @param {ClassInput} input
 * @returns {Promise<string[]>}
 */
export async function postStepClass({ dir, withoutRowid = [], label = dir }) {
  const journal = /** @type {{ entries: JournalEntry[] }} */ (
    JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8'))
  );
  /** @type {[string, string][]} */
  const writes = [];
  /** @type {Snapshot | null} */
  let previous = null;
  /** @type {Trigger[]} */
  let triggers = [];
  for (const entry of journal.entries) {
    const snapshotPath = path.join(dir, 'meta', snapshotName(entry.tag));
    const file = path.join(label, `${entry.tag}.sql`);
    if (!existsSync(snapshotPath)) {
      throw new PostStepRefusal([
        `refused ${file}: its snapshot meta/${snapshotName(entry.tag)} is missing`,
      ]);
    }
    const snapshot = /** @type {Snapshot} */ (JSON.parse(readFileSync(snapshotPath, 'utf8')));
    const sqlPath = path.join(dir, `${entry.tag}.sql`);
    const sql = readFileSync(sqlPath, 'utf8');
    if (!isMarked(sql)) {
      try {
        const out = await postStepMigration({
          sql,
          breakpoints: entry.breakpoints !== false,
          previousSnapshot: previous,
          newSnapshot: snapshot,
          withoutRowid,
          triggers,
        });
        writes.push([sqlPath, out]);
      } catch (error) {
        if (error instanceof PostStepRefusal)
          throw new PostStepRefusal([`refused ${file}`, ...error.lines.map((l) => `  ${l}`)]);
        throw error;
      }
    }
    triggers = triggersAfter(triggers, sql, snapshot);
    previous = snapshot;
  }
  for (const [file, text] of writes) writeFileSync(file, text);
  return writes.map(([file]) => path.basename(file, '.sql'));
}
