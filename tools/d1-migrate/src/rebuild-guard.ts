/**
 * The rebuild guard: reads one drizzle-kit SQLite migration against the snapshot it was diffed
 * from and the snapshot it wrote, and names what would damage rows when D1 applies it.
 *
 * - A table rebuild (`__new_<T>`) whose fill list names a column the old table lacks at that
 *   point: SQLite reads an unknown double-quoted name as a string, so every row gets the name.
 * - A `DROP TABLE` that runs while another table holding rows references the dropped table:
 *   D1 keeps foreign keys on in a migration, so the drop deletes, nulls or fails those rows.
 * - A `CREATE INDEX` on a table before its rebuild, which the rebuild's `DROP TABLE` loses.
 * - Anything outside an allowlist is refused as unrecognised, so a drizzle-kit release that
 *   changes the shape stops generation. Every statement must parse into a shape drizzle-kit
 *   0.31.11's SQLite convertors write: `CREATE TABLE`, `DROP TABLE`, `ALTER TABLE` `RENAME TO`,
 *   `RENAME COLUMN`, `ADD` or `DROP COLUMN`, `CREATE INDEX`, `DROP INDEX`, `CREATE VIEW`,
 *   `DROP VIEW`, or a rebuild. A rebuild is the four consecutive statements drizzle-kit writes:
 *   `CREATE TABLE __new_<T>`, `INSERT INTO __new_<T> … SELECT … FROM <T>`, `DROP TABLE <T>`,
 *   `ALTER TABLE __new_<T> RENAME TO <T>`. `PRAGMA foreign_keys=OFF` may stand only right
 *   before the first rebuild and `=ON` only right after it, where drizzle-kit 0.31.11 writes
 *   them (it drops the later rebuilds' copies as duplicates). Anything inside or between those
 *   statements, an `INSERT` or `__new_` name (any quoting, any case) outside a rebuild, a
 *   comment, a statement ending inside an open quote, or two statements in one breakpoint chunk
 *   is refused too. The reason names the statement and quotes its text.
 *
 * Pure: no file system. `generate.ts` picks the migration and its previous snapshot.
 */
export { findUnnamedSnapshot, recordTree, restoreTree, type TreeRecord } from './tree.js';

/** The parts of a drizzle-kit SQLite snapshot the guard reads. */
export interface SnapshotTable {
  name?: string;
  columns: Record<string, unknown>;
  indexes?: Record<string, { name?: string } | undefined>;
  foreignKeys?: Record<string, { tableTo?: string } | undefined>;
}
export interface Snapshot {
  tables: Record<string, SnapshotTable | undefined>;
  _meta?: { tables?: Record<string, string> };
}

export interface CheckInput {
  /** The migration's SQL as drizzle-kit wrote it. */
  sql: string;
  /** The journal entry's `breakpoints`. */
  breakpoints: boolean;
  /** The snapshot drizzle-kit diffed against, or null for a schema's first migration. */
  previousSnapshot: Snapshot | null;
  /** The snapshot drizzle-kit wrote with the migration. */
  newSnapshot: Snapshot;
}

/** A rebuilt table whose fill list names a column it lacks before the migration. */
export interface OffendingFill {
  table: string;
  column: string;
}

/** A `CREATE INDEX` on a table before its rebuild, whose `DROP TABLE` loses the index. */
export interface IndexBeforeRebuild {
  table: string;
  index: string;
}

export type RefusedDropKind =
  | 'rebuilt-self-referencing'
  | 'rebuilt-referenced'
  | 'rebuilt-key-added-first'
  | 'dropped-still-referenced';

/** A `DROP TABLE` that acts on the rows of the tables that reference the dropped one. */
export interface RefusedDrop {
  table: string;
  kind: RefusedDropKind;
  referencing: string[];
}

export interface FillCheckResult {
  fills: OffendingFill[];
  indexes: IndexBeforeRebuild[];
  /** Set when a statement or its position is outside the shapes the guard reads. */
  unrecognised?: string;
}

export interface MigrationCheckResult extends FillCheckResult {
  drops: RefusedDrop[];
}

const NEW_PREFIX = '__new_';
const IDENT = '(`(?:[^`]|``)+`|"(?:[^"]|"")+")';
const IDENT_LIST = `(${IDENT}(?:\\s*,\\s*${IDENT})*)`;

function unquote(quoted: string): string {
  const quote = quoted[0];
  return quoted.slice(1, -1).replaceAll(`${quote}${quote}`, quote ?? '');
}

/** SQLite resolves names ASCII case-insensitively. */
function fold(name: string): string {
  return name.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function parseIdentList(list: string): string[] | undefined {
  const items: string[] = [];
  const re = new RegExp(`^\\s*${IDENT}\\s*(,|$)`);
  let rest = list;
  while (rest.trim() !== '') {
    const match = re.exec(rest);
    if (!match?.[1]) return undefined;
    items.push(unquote(match[1]));
    rest = rest.slice(match[0].length);
    if (match[2] !== ',' && rest.trim() !== '') return undefined;
  }
  return items;
}

/** A statement's text as the guard reads it outside quotes. */
interface Lexed {
  /** The top-level statements, split on `;` outside quotes. */
  statements: string[];
  /** The text with every quoted run replaced by `_`, so keywords inside names do not count. */
  bare: string;
  /** A `--` or `/*` comment outside quotes. */
  comment: boolean;
  /** The text ends inside a quote, so whatever follows it would be read as part of that quote. */
  open: boolean;
}

function lex(sql: string): Lexed {
  const statements: string[] = [];
  let current = '';
  let bare = '';
  let comment = false;
  let quote: string | undefined;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i] ?? '';
    current += c;
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
    } else if (c === "'" || c === '"' || c === '`') {
      quote = c;
      bare += '_';
    } else if (c === '[') {
      quote = ']';
      bare += '_';
    } else if ((c === '-' && sql[i + 1] === '-') || (c === '/' && sql[i + 1] === '*')) {
      comment = true;
      bare += c;
    } else if (c === ';') {
      statements.push(current.trim());
      current = '';
      bare += c;
    } else {
      bare += c;
    }
  }
  statements.push(current.trim());
  return { statements: statements.filter((s) => s !== '' && s !== ';'), bare, comment, open: quote !== undefined };
}

/** Splits a migration's SQL into statements, trimmed, empty ones dropped. */
export function splitStatements(sql: string, breakpoints: boolean): string[] {
  if (breakpoints) {
    return sql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter((s) => s !== '');
  }
  return lex(sql).statements;
}

type Statement =
  | { kind: 'createTable'; table: string }
  | { kind: 'insertSelect'; table: string; into: string[]; select: string[]; from: string }
  | { kind: 'dropTable'; table: string }
  | { kind: 'renameTable'; table: string; to: string }
  | { kind: 'renameColumn'; table: string; from: string; to: string }
  | { kind: 'addColumn'; table: string; column: string }
  | { kind: 'dropColumn'; table: string; column: string }
  | { kind: 'createIndex'; table: string; index: string }
  | { kind: 'dropIndex'; index: string }
  | { kind: 'other' };

const END = '\\s*;?\\s*$';
const PATTERNS: [RegExp, (m: RegExpExecArray) => Statement | undefined][] = [
  [
    new RegExp(`^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s*\\(`, 'i'),
    (m) => ({ kind: 'createTable', table: unquote(m[1] ?? '') }),
  ],
  [
    new RegExp(
      `^INSERT\\s+INTO\\s+${IDENT}\\s*\\(${IDENT_LIST}\\)\\s*SELECT\\s+${IDENT_LIST}\\s+FROM\\s+${IDENT}${END}`,
      'i',
    ),
    (m) => {
      const into = parseIdentList(m[2] ?? '');
      const select = parseIdentList(m[5] ?? '');
      if (!into || !select) return undefined;
      return {
        kind: 'insertSelect',
        table: unquote(m[1] ?? ''),
        into,
        select,
        from: unquote(m[8] ?? ''),
      };
    },
  ],
  [
    new RegExp(`^DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}${END}`, 'i'),
    (m) => ({ kind: 'dropTable', table: unquote(m[1] ?? '') }),
  ],
  [
    new RegExp(`^ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+TO\\s+${IDENT}${END}`, 'i'),
    (m) => ({ kind: 'renameTable', table: unquote(m[1] ?? ''), to: unquote(m[2] ?? '') }),
  ],
  [
    new RegExp(
      `^ALTER\\s+TABLE\\s+${IDENT}\\s+RENAME\\s+(?:COLUMN\\s+)?${IDENT}\\s+TO\\s+${IDENT}${END}`,
      'i',
    ),
    (m) => ({
      kind: 'renameColumn',
      table: unquote(m[1] ?? ''),
      from: unquote(m[2] ?? ''),
      to: unquote(m[3] ?? ''),
    }),
  ],
  [
    new RegExp(`^ALTER\\s+TABLE\\s+${IDENT}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT}`, 'i'),
    (m) => ({ kind: 'addColumn', table: unquote(m[1] ?? ''), column: unquote(m[2] ?? '') }),
  ],
  [
    new RegExp(`^ALTER\\s+TABLE\\s+${IDENT}\\s+DROP\\s+(?:COLUMN\\s+)?${IDENT}${END}`, 'i'),
    (m) => ({ kind: 'dropColumn', table: unquote(m[1] ?? ''), column: unquote(m[2] ?? '') }),
  ],
  [
    new RegExp(
      `^CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${IDENT}\\s+ON\\s+${IDENT}`,
      'i',
    ),
    (m) => ({ kind: 'createIndex', index: unquote(m[1] ?? ''), table: unquote(m[2] ?? '') }),
  ],
  [
    new RegExp(`^DROP\\s+INDEX\\s+(?:IF\\s+EXISTS\\s+)?${IDENT}${END}`, 'i'),
    (m) => ({ kind: 'dropIndex', index: unquote(m[1] ?? '') }),
  ],
];

function parseStatement(text: string): Statement | undefined {
  for (const [re, build] of PATTERNS) {
    const match = re.exec(text);
    if (match) return build(match);
  }
  return { kind: 'other' };
}

/** A statement names an identifier starting with `__new_`, under any quoting and in any case. */
function namesNewTable(text: string): boolean {
  return /(^|[^A-Za-z0-9_$])__new_/i.test(text);
}

const PRAGMA = /^PRAGMA\s+foreign_keys\s*=\s*(ON|OFF)\s*;?$/i;

/** Statements drizzle-kit writes that the check need not read; `findBlocks` places the PRAGMA. */
const PASSED = [PRAGMA, /^CREATE\s+VIEW\s/i, /^DROP\s+VIEW\s/i];

/** Keywords whose statement must parse to its kind, or the migration is unrecognised. */
const KEYWORDS: [RegExp, Statement['kind'], string][] = [
  [/\bDROP\s+TABLE\b/i, 'dropTable', 'DROP TABLE'],
  [/\bRENAME\s+TO\b/i, 'renameTable', 'RENAME TO'],
  [/\bINSERT\s+INTO\b/i, 'insertSelect', 'INSERT INTO'],
];

interface Block {
  table: string;
  create: number;
  insert: number;
  drop: number;
  rename: number;
  fill: string[];
}

interface Parsed {
  texts: string[];
  statements: Statement[];
}

function parse(sql: string, breakpoints: boolean): Parsed | string {
  const texts = splitStatements(sql, breakpoints);
  if (!breakpoints && lex(sql).comment) return 'the migration has a comment';
  // SQLite reads the whole file: a quote left open in one chunk swallows the breakpoint after it.
  if (!breakpoints && lex(sql).open) return 'the migration ends inside an open quote';
  const statements: Statement[] = [];
  for (const [i, text] of texts.entries()) {
    const lexed = lex(text);
    if (lexed.open) return `statement ${i + 1} ends inside an open quote`;
    if (lexed.comment) return `statement ${i + 1} has a comment`;
    if (lexed.statements.length > 1) return `statement ${i + 1} holds more than one statement`;
    const statement = parseStatement(text);
    if (statement === undefined) return `statement ${i + 1} does not parse`;
    for (const [re, kind, words] of KEYWORDS) {
      if (re.test(lexed.bare) && statement.kind !== kind) {
        return `statement ${i + 1}: this check cannot read its ${words}`;
      }
    }
    if (statement.kind === 'other' && !PASSED.some((re) => re.test(text))) {
      return `statement ${i + 1}: this check cannot read it`;
    }
    if (statement.kind === 'insertSelect' && !statement.table.startsWith(NEW_PREFIX)) {
      return `statement ${i + 1}: an INSERT outside a rebuild`;
    }
    statements.push(statement);
  }
  return { texts, statements };
}

/** Step 6: every statement naming a `__new_` table belongs to one complete block. */
function findBlocks({ texts, statements }: Parsed): Block[] | string {
  const partial = new Map<string, Partial<Block>>();
  for (const [i, text] of texts.entries()) {
    if (!namesNewTable(text)) continue;
    const s = statements[i];
    if (s?.kind === 'createTable' && s.table.startsWith(NEW_PREFIX)) {
      const table = s.table.slice(NEW_PREFIX.length);
      if (partial.has(table)) return `two rebuilds of \`${table}\``;
      partial.set(table, { table, create: i });
    } else if (s?.kind === 'insertSelect' && s.table.startsWith(NEW_PREFIX)) {
      const block = partial.get(s.table.slice(NEW_PREFIX.length));
      if (!block || block.insert !== undefined) return `statement ${i + 1}: an INSERT outside a rebuild`;
      if (s.from !== block.table) return `statement ${i + 1}: a rebuild filled from another table`;
      if (s.into.length !== s.select.length || s.into.some((c, k) => c !== s.select[k])) {
        return `statement ${i + 1}: unequal fill lists`;
      }
      block.insert = i;
      block.fill = s.into;
    } else if (
      s?.kind === 'renameTable' &&
      s.table.startsWith(NEW_PREFIX) &&
      s.to === s.table.slice(NEW_PREFIX.length)
    ) {
      const block = partial.get(s.to);
      if (block?.insert === undefined || block.rename !== undefined) {
        return `statement ${i + 1}: a RENAME TO outside a rebuild`;
      }
      block.rename = i;
    } else {
      return `statement ${i + 1} names a \`${NEW_PREFIX}\` table outside a rebuild`;
    }
  }
  const blocks: Block[] = [];
  for (const block of partial.values()) {
    const { table, create, insert, rename, fill } = block;
    if (table === undefined || create === undefined || insert === undefined || rename === undefined || !fill) {
      return `the rebuild of \`${block.table ?? ''}\` is incomplete`;
    }
    const drop = create + 2;
    if (rename === drop) return `the rebuild of \`${table}\` has no DROP TABLE`;
    const s = statements[drop];
    const inPlace = [insert === create + 1, s?.kind === 'dropTable' && s.table === table, rename === create + 3];
    const misplaced = inPlace.indexOf(false);
    if (misplaced >= 0) {
      return `statement ${String(create + misplaced + 2)}: inside the rebuild of \`${table}\`, where drizzle-kit writes only its INSERT, DROP TABLE and RENAME TO`;
    }
    blocks.push({ table, create, insert, drop, rename, fill });
  }
  blocks.sort((a, b) => a.create - b.create);
  const first = blocks[0];
  for (const [i, text] of texts.entries()) {
    const pragma = PRAGMA.exec(text.trim());
    if (!pragma) continue;
    const off = pragma[1]?.toUpperCase() === 'OFF';
    if (first === undefined || i !== (off ? first.create - 1 : first.rename + 1)) {
      return `statement ${String(i + 1)}: a PRAGMA foreign_keys where drizzle-kit does not write one`;
    }
  }
  return blocks;
}

/** Step 7: the migration's table renames, cross-checked with the new snapshot's `_meta.tables`. */
function tableRenames(parsed: Parsed, newSnapshot: Snapshot): Map<string, string> | string {
  const fromSql = new Map<string, string>();
  for (const s of parsed.statements) {
    if (s.kind === 'renameTable' && !s.table.startsWith(NEW_PREFIX)) fromSql.set(s.table, s.to);
  }
  const fromMeta = new Map<string, string>();
  for (const [from, to] of Object.entries(newSnapshot._meta?.tables ?? {})) {
    const f = parseIdentList(from)?.[0];
    const t = parseIdentList(to)?.[0];
    if (f === undefined || t === undefined) return 'the snapshot names a table rename this check cannot read';
    fromMeta.set(f, t);
  }
  if (fromSql.size !== fromMeta.size || [...fromSql].some(([f, t]) => fromMeta.get(f) !== t)) {
    return 'the table renames in the migration differ from its snapshot';
  }
  return fromSql;
}

function findTable(snapshot: Snapshot | null, name: string): SnapshotTable | undefined {
  if (!snapshot) return undefined;
  const direct = snapshot.tables[name];
  if (direct) return direct;
  const key = Object.keys(snapshot.tables).find((t) => fold(t) === fold(name));
  return key === undefined ? undefined : snapshot.tables[key];
}

function indexTable(snapshot: Snapshot | null, index: string): string | undefined {
  if (!snapshot) return undefined;
  for (const [name, table] of Object.entries(snapshot.tables)) {
    if (table?.indexes && Object.keys(table.indexes).some((i) => fold(i) === fold(index))) {
      return name;
    }
  }
  return undefined;
}

/** The table a statement acts on, as step 8 counts it; undefined when it acts on none. */
function targetOf(s: Statement, previous: Snapshot | null): string | undefined {
  switch (s.kind) {
    case 'renameTable':
    case 'renameColumn':
    case 'addColumn':
    case 'dropColumn':
    case 'createIndex':
    case 'dropTable':
    case 'insertSelect':
      return s.table;
    case 'dropIndex':
      return indexTable(previous, s.index);
    default:
      return undefined;
  }
}

/** Steps 7 and 8 for one block. */
function checkBlock(
  block: Block,
  parsed: Parsed,
  renames: Map<string, string>,
  previous: Snapshot | null,
  result: FillCheckResult,
): string | undefined {
  const renamedFrom = [...renames].find(([, to]) => to === block.table)?.[0];
  const source = renamedFrom ?? block.table;
  const sourceTable = findTable(previous, source);
  if (!sourceTable) return `the rebuilt table \`${block.table}\` is not in the previous snapshot`;
  let columns = Object.keys(sourceTable.columns);
  let current = source;
  for (let i = 0; i < block.create; i++) {
    const s = parsed.statements[i];
    if (!s) continue;
    const target = targetOf(s, previous);
    if (target === undefined) continue;
    const onTable =
      s.kind === 'dropIndex' ? fold(target) === fold(source) : fold(target) === fold(current);
    if (!onTable) continue;
    switch (s.kind) {
      case 'renameTable':
        current = s.to;
        break;
      case 'renameColumn':
        columns = columns.map((c) => (fold(c) === fold(s.from) ? s.to : c));
        break;
      case 'addColumn':
        columns = [...columns, s.column];
        break;
      case 'dropColumn':
        columns = columns.filter((c) => fold(c) !== fold(s.column));
        break;
      case 'dropIndex':
        break;
      case 'createIndex':
        result.indexes.push({ table: block.table, index: s.index });
        break;
      default:
        return `statement ${i + 1} changes \`${block.table}\` before its rebuild`;
    }
  }
  if (fold(current) !== fold(block.table)) {
    return `\`${source}\` is not renamed to \`${block.table}\` before its rebuild`;
  }
  const have = new Set(columns.map(fold));
  for (const column of block.fill) {
    if (!have.has(fold(column))) result.fills.push({ table: block.table, column });
  }
  return undefined;
}

interface Analysis {
  parsed: Parsed;
  blocks: Block[];
  renames: Map<string, string>;
  result: FillCheckResult;
}

/** The statement's text on one line, cut to 200 characters, for a reason that names it. */
function quote(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

/** Appends the text of the statement a reason names (`statement N…`) to the reason. */
function withText(reason: string, input: CheckInput): string {
  const n = /^statement (\d+)/.exec(reason)?.[1];
  const text = n === undefined ? undefined : splitStatements(input.sql, input.breakpoints)[Number(n) - 1];
  return text === undefined ? reason : `${reason}: ${quote(text)}`;
}

function analyse(input: CheckInput): Analysis | FillCheckResult {
  const found = analyseStatements(input);
  return 'unrecognised' in found && found.unrecognised !== undefined
    ? { fills: [], indexes: [], unrecognised: withText(found.unrecognised, input) }
    : found;
}

function analyseStatements(input: CheckInput): Analysis | FillCheckResult {
  const result: FillCheckResult = { fills: [], indexes: [] };
  const parsed = parse(input.sql, input.breakpoints);
  if (typeof parsed === 'string') return { ...result, unrecognised: parsed };
  const blocks = findBlocks(parsed);
  if (typeof blocks === 'string') return { ...result, unrecognised: blocks };
  if (input.previousSnapshot === null && parsed.texts.some(namesNewTable)) {
    return { ...result, unrecognised: `a \`${NEW_PREFIX}\` table in a migration with no previous snapshot` };
  }
  const renames = tableRenames(parsed, input.newSnapshot);
  if (typeof renames === 'string') return { ...result, unrecognised: renames };
  for (const block of blocks) {
    const reason = checkBlock(block, parsed, renames, input.previousSnapshot, result);
    if (reason !== undefined) return { fills: [], indexes: [], unrecognised: reason };
  }
  return { parsed, blocks, renames, result };
}

/**
 * The fill check (Design steps 4-8): the rebuilds whose fill list names a column the old table
 * lacks, the `CREATE INDEX` statements a rebuild would lose, or why the migration cannot be read.
 */
export function checkFills(input: CheckInput): FillCheckResult {
  const analysis = analyse(input);
  return 'parsed' in analysis ? analysis.result : analysis;
}

function keysTo(table: SnapshotTable | undefined): string[] {
  return Object.values(table?.foreignKeys ?? {})
    .map((fk) => fk?.tableTo)
    .filter((to): to is string => typeof to === 'string');
}

/** The previous snapshot's tables and keys under the migration's new table names. */
function renamedPrevious(previous: Snapshot | null, renames: Map<string, string>): Map<string, string[]> {
  const rename = (name: string): string => renames.get(name) ?? name;
  const out = new Map<string, string[]>();
  for (const [name, table] of Object.entries(previous?.tables ?? {})) {
    out.set(fold(rename(name)), keysTo(table).map((to) => fold(rename(to))));
  }
  return out;
}

/** Step 9: no `DROP TABLE` acts on rows that reference the table it drops. */
function checkDrops(analysis: Analysis, input: CheckInput): RefusedDrop[] {
  const { parsed, blocks, renames } = analysis;
  const holding = new Map<string, { display: string; keys: string[] }>();
  for (const [name, table] of Object.entries(input.previousSnapshot?.tables ?? {})) {
    holding.set(fold(name), { display: name, keys: keysTo(table).map(fold) });
  }
  const previousRenamed = renamedPrevious(input.previousSnapshot, renames);
  const blockDrops = new Map(blocks.map((b) => [b.drop, b]));
  const refused = new Map<string, RefusedDrop>();
  for (const [i, s] of parsed.statements.entries()) {
    if (s.kind === 'insertSelect' && s.table.startsWith(NEW_PREFIX)) {
      const rebuilt = s.table.slice(NEW_PREFIX.length);
      const keys = keysTo(findTable(input.newSnapshot, rebuilt)).map(fold);
      holding.set(fold(s.table), { display: s.table, keys });
    } else if (s.kind === 'renameTable') {
      const moved = holding.get(fold(s.table));
      holding.delete(fold(s.table));
      for (const entry of holding.values()) {
        entry.keys = entry.keys.map((k) => (k === fold(s.table) ? fold(s.to) : k));
      }
      if (moved) {
        moved.keys = moved.keys.map((k) => (k === fold(s.table) ? fold(s.to) : k));
        holding.set(fold(s.to), { display: s.to, keys: moved.keys });
      }
    } else if (s.kind === 'dropTable') {
      const dropped = fold(s.table);
      const block = blockDrops.get(i);
      for (const [name, entry] of holding) {
        if (name === dropped || !entry.keys.includes(dropped)) continue;
        const isCopy = name.startsWith(NEW_PREFIX);
        const base = isCopy ? name.slice(NEW_PREFIX.length) : name;
        let kind: RefusedDropKind;
        if (!block) kind = 'dropped-still-referenced';
        else if (isCopy && base === dropped) kind = 'rebuilt-self-referencing';
        else if (!isCopy && previousRenamed.get(base)?.includes(dropped)) kind = 'rebuilt-referenced';
        else if (isCopy && previousRenamed.get(base)?.includes(dropped)) kind = 'rebuilt-referenced';
        else kind = 'rebuilt-key-added-first';
        const display = entry.display.startsWith(NEW_PREFIX)
          ? entry.display.slice(NEW_PREFIX.length)
          : entry.display;
        const id = `${dropped}\u0000${kind}`;
        const drop = refused.get(id) ?? { table: s.table, kind, referencing: [] };
        if (!drop.referencing.includes(display)) drop.referencing.push(display);
        refused.set(id, drop);
      }
      holding.delete(dropped);
    }
  }
  return [...refused.values()];
}

/** The fill check and the drop check (Design steps 4-9) for D1's `generate`. */
export function checkMigration(input: CheckInput): MigrationCheckResult {
  const analysis = analyse(input);
  if (!('parsed' in analysis)) return { ...analysis, drops: [] };
  return { ...analysis.result, drops: checkDrops(analysis, input) };
}
