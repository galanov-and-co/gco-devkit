// Captures the migration test's planted trees with the host's drizzle-kit (0.31.11): run once from the host's
// directory, `node tests/fixtures/migration-rules/capture.mjs`, and commit the `<case>.json` files it writes beside
// itself. Each tree is built in a temporary directory by real `drizzle-kit generate` runs (driver `durable-sqlite`,
// the default `index` prefix), then planted by the edit its case names (a merge, a rebase resolution, a raised or
// lowered `when`, a lost key). Each `.sql` gets the post-step's mark line, as `pnpm db:generate` writes it, except
// the unmarked case's. `migrations.js` is imported as the class imports it (`.sql` as text, `.json` parsed), and the
// fixture records the class's journal, its snapshots and `.sql` files raw, and that module.
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOST = process.cwd();
const HERE = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.join(HOST, 'node_modules/drizzle-kit');
const KIT_VERSION = JSON.parse(readFileSync(path.join(KIT, 'package.json'), 'utf8')).version;
if (KIT_VERSION !== '0.31.11')
  throw new Error(`drizzle-kit ${KIT_VERSION}: the fixtures pin 0.31.11`);
const MARK = '-- gco:object-post-step v1';
const WORK = mkdtempSync(path.join(tmpdir(), 'migration-rules-'));

registerHooks({
  load(url, context, next) {
    const file = url.split('?')[0];
    if (file.endsWith('.sql') || file.endsWith('.json')) {
      const text = readFileSync(fileURLToPath(file), 'utf8');
      const value = file.endsWith('.json') ? text : JSON.stringify(text);
      return { format: 'module', shortCircuit: true, source: `export default ${value};` };
    }
    return next(url, context);
  },
});

const TABLES = {
  t: "export const t = sqliteTable('t', { id: integer('id').primaryKey() });",
  tx: "export const t = sqliteTable('t', { id: integer('id').primaryKey(), x: text('x') });",
  txy: "export const t = sqliteTable('t', { id: integer('id').primaryKey(), x: text('x'), y: text('y') });",
  u: "export const u = sqliteTable('u', { id: integer('id').primaryKey() });",
};

/** A host-shaped directory holding one class, `drizzle/<cls>.config.ts` pointing at `src/<cls>.schema.ts`. */
function tree(name, cls = 'Room') {
  const dir = path.join(WORK, name);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  mkdirSync(path.join(dir, 'drizzle'), { recursive: true });
  symlinkSync(path.join(HOST, 'node_modules'), path.join(dir, 'node_modules'));
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(
    path.join(dir, `drizzle/${cls}.config.ts`),
    "import { defineConfig } from 'drizzle-kit';\n" +
      `export default defineConfig({ dialect: 'sqlite', driver: 'durable-sqlite', schema: './src/${cls}.schema.ts', out: './drizzle/${cls}' });\n`,
  );
  return { dir, cls, out: path.join(dir, 'drizzle', cls) };
}

/** A copy of a tree under a new name, its node_modules link made again. */
function copy(from, name) {
  const to = tree(name, from.cls);
  cpSync(from.out, to.out, { recursive: true });
  cpSync(path.join(from.dir, 'src'), path.join(to.dir, 'src'), { recursive: true });
  return to;
}

/** One `drizzle-kit generate` on the tree's schema, then the mark on each new `.sql` unless `mark` is false. */
function generate(t, tables, { mark = true } = {}) {
  writeFileSync(
    path.join(t.dir, `src/${t.cls}.schema.ts`),
    "import { sqliteTable, integer, text } from 'drizzle-orm/sqlite-core';\n" +
      tables.map((table) => TABLES[table]).join('\n') +
      '\n',
  );
  const before = new Set(sqls(t));
  const output = execFileSync(
    process.execPath,
    [path.join(KIT, 'bin.cjs'), 'generate', '--config', `drizzle/${t.cls}.config.ts`],
    { cwd: t.dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const added = sqls(t).filter((file) => !before.has(file));
  if (added.length !== 1) throw new Error(`generate wrote ${added.length} migrations:\n${output}`);
  if (mark) markFile(t, added[0]);
  return t;
}

function sqls(t) {
  if (!existsSync(t.out)) return [];
  return readdirSync(t.out).filter((file) => file.endsWith('.sql'));
}

function markFile(t, file) {
  const at = path.join(t.out, file);
  writeFileSync(at, `${MARK}\n${readFileSync(at, 'utf8')}`);
}

function readJournal(t) {
  return JSON.parse(readFileSync(path.join(t.out, 'meta/_journal.json'), 'utf8'));
}

function writeJournal(t, journal) {
  writeFileSync(path.join(t.out, 'meta/_journal.json'), JSON.stringify(journal, null, 2));
}

/** `migrations.js` from the journal, in drizzle-kit 0.31.11's own layout, as a merge resolved by hand leaves it. */
function writeMigrationsJs(t) {
  const entries = readJournal(t).entries;
  const key = (entry) => `m${String(entry.idx).padStart(4, '0')}`;
  writeFileSync(
    path.join(t.out, 'migrations.js'),
    "import journal from './meta/_journal.json';\n" +
      entries.map((entry) => `import ${key(entry)} from './${entry.tag}.sql';\n`).join('') +
      `\n  export default {\n    journal,\n    migrations: {\n      ${entries.map(key).join(',\n')}\n    }\n  }\n  `,
  );
}

/** Removes the entries from `idx` on (their `.sql`, snapshot and journal entry), `migrations.js` as before them. */
function dropFrom(t, idx) {
  const journal = readJournal(t);
  for (const entry of journal.entries.slice(idx)) {
    rmSync(path.join(t.out, `${entry.tag}.sql`));
    rmSync(path.join(t.out, `meta/${entry.tag.split('_')[0]}_snapshot.json`));
  }
  writeJournal(t, { ...journal, entries: journal.entries.slice(0, idx) });
  writeMigrationsJs(t);
}

/**
 * A merge that keeps both sides' entries: `main`'s tree, then the branch's entries from `from` on, renumbered after
 * main's, each with its own `.sql`, snapshot (still pointing at its old parent) and `when`.
 */
function merge(main, branch, from, name) {
  const t = copy(main, name);
  const journal = readJournal(t);
  for (const entry of readJournal(branch).entries.slice(from)) {
    const idx = journal.entries.length;
    const prefix = String(idx).padStart(4, '0');
    const tag = `${prefix}_${entry.tag.split('_').slice(1).join('_')}`;
    cpSync(path.join(branch.out, `${entry.tag}.sql`), path.join(t.out, `${tag}.sql`));
    cpSync(
      path.join(branch.out, `meta/${entry.tag.split('_')[0]}_snapshot.json`),
      path.join(t.out, `meta/${prefix}_snapshot.json`),
    );
    journal.entries.push({ ...entry, idx, tag });
  }
  writeJournal(t, journal);
  writeMigrationsJs(t);
  return t;
}

function setWhen(t, idx, when) {
  const journal = readJournal(t);
  journal.entries[idx].when = when(journal.entries);
  writeJournal(t, journal);
  return t;
}

/** The class directory as the migration test reads it. */
async function read(t) {
  const meta = path.join(t.out, 'meta');
  const raw = (dir, files) =>
    Object.fromEntries(files.map((file) => [file, readFileSync(path.join(dir, file), 'utf8')]));
  const url = `${pathToFileURL(path.join(t.out, 'migrations.js')).href}?capture=${Math.random()}`;
  const module = (await import(url)).default;
  return {
    journal: readJournal(t),
    snapshots: raw(
      meta,
      readdirSync(meta)
        .filter((file) => file.endsWith('_snapshot.json'))
        .sort(),
    ),
    sqls: raw(t.out, sqls(t).sort()),
    module: { journal: module.journal, migrations: module.migrations },
  };
}

/** Writes `<name>.json`: the classes `src/worker.generated.ts` lists and each one's directory. */
async function emit(name, listed, trees) {
  const classes = {};
  for (const t of trees) classes[t.cls] = await read(t);
  writeFileSync(
    path.join(HERE, `${name}.json`),
    `${JSON.stringify({ drizzleKit: KIT_VERSION, listed, classes }, null, 2)}\n`,
  );
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

// The base and its two branches: main adds table u, the branch adds t.x (and, for the two-entry merge, t.y).
const base = generate(tree('base'), ['t']);
const early = generate(copy(base, 'early'), ['tx']); // generated before main's entry
await pause();
const main = generate(copy(base, 'main'), ['t', 'u']);
await pause();
const late = generate(copy(base, 'late'), ['tx']); // generated after main's entry
const lateTwo = generate(generate(copy(base, 'late-two'), ['tx']), ['txy']);
const plain = generate(copy(main, 'plain'), ['tx', 'u']);

/** The fix a consistency failure names: main's directory back, then one generate of the branch's schema. */
const restored = (name, tables) => generate(copy(main, name), tables);
/** The fix a broken chain names: from the named entry on removed, then one generate. */
const regenerated = (from, idx, name, tables) => {
  const t = copy(from, name);
  dropFrom(t, idx);
  return generate(t, tables);
};

await emit('in-order', ['Room'], [main]);
await emit('when-below', ['Room'], [setWhen(copy(main, 'when-below'), 1, (e) => e[0].when - 1000)]);
await emit(
  'when-below-fixed',
  ['Room'],
  [setWhen(copy(main, 'when-below-fixed'), 1, (e) => e[0].when + 1)],
);
await emit('when-equal', ['Room'], [setWhen(copy(main, 'when-equal'), 1, (e) => e[0].when)]);
await emit(
  'when-equal-fixed',
  ['Room'],
  [setWhen(copy(main, 'when-equal-fixed'), 1, (e) => e[0].when + 1)],
);

const inOrderMerge = merge(main, late, 1, 'merge-in-order');
await emit('merge-in-order', ['Room'], [inOrderMerge]);
await emit(
  'merge-in-order-fixed',
  ['Room'],
  [regenerated(inOrderMerge, 2, 'merge-in-order-fixed', ['tx', 'u'])],
);
const outOfOrder = merge(main, early, 1, 'merge-out-of-order');
await emit('merge-out-of-order', ['Room'], [outOfOrder]);
await emit(
  'merge-out-of-order-fixed',
  ['Room'],
  [regenerated(outOfOrder, 2, 'merge-out-of-order-fixed', ['tx', 'u'])],
);
const raised = setWhen(copy(outOfOrder, 'merge-out-of-order-raised'), 2, (e) => e[1].when + 1000);
await emit('merge-out-of-order-raised', ['Room'], [raised]);
await emit(
  'merge-out-of-order-raised-fixed',
  ['Room'],
  [regenerated(raised, 2, 'raised-fixed', ['tx', 'u'])],
);
const two = merge(main, lateTwo, 1, 'merge-two-entries');
await emit('merge-two-entries', ['Room'], [two]);
await emit(
  'merge-two-entries-fixed',
  ['Room'],
  [regenerated(two, 2, 'merge-two-entries-fixed', ['txy', 'u'])],
);

// A migration undone by deleting its .sql and journal entry, its snapshot left in meta/.
const undone = generate(copy(main, 'unnamed-snapshot'), ['tx', 'u']);
const undoneJournal = readJournal(undone);
rmSync(path.join(undone.out, `${undoneJournal.entries[2].tag}.sql`));
writeJournal(undone, { ...undoneJournal, entries: undoneJournal.entries.slice(0, 2) });
writeMigrationsJs(undone);
await emit('unnamed-snapshot', ['Room'], [undone]);
rmSync(path.join(undone.out, 'meta/0002_snapshot.json'));
await emit('unnamed-snapshot-fixed', ['Room'], [undone]);

// A rebase of the branch onto main resolved to the branch's side of the journal, snapshot and migrations.js:
// main's .sql stays, named by no entry.
const branchSide = copy(early, 'rebase-branch-side');
cpSync(
  path.join(main.out, `${readJournal(main).entries[1].tag}.sql`),
  path.join(branchSide.out, `${readJournal(main).entries[1].tag}.sql`),
);
await emit('rebase-branch-side', ['Room'], [branchSide]);
await emit(
  'rebase-branch-side-fixed',
  ['Room'],
  [restored('rebase-branch-side-fixed', ['tx', 'u'])],
);

// The rebase resolved to main's side of the journal and snapshot and to the branch's side of migrations.js.
const mainSide = copy(main, 'rebase-main-journal-branch-js');
cpSync(
  path.join(early.out, `${readJournal(early).entries[1].tag}.sql`),
  path.join(mainSide.out, `${readJournal(early).entries[1].tag}.sql`),
);
cpSync(path.join(early.out, 'migrations.js'), path.join(mainSide.out, 'migrations.js'));
await emit('rebase-main-journal-branch-js', ['Room'], [mainSide]);
await emit(
  'rebase-main-journal-branch-js-fixed',
  ['Room'],
  [restored('rebase-main-journal-branch-js-fixed', ['tx', 'u'])],
);

// migrations.js without its last key (its import and its key gone).
const lostKey = copy(plain, 'migrations-js-lost-key');
const lostKeyTag = readJournal(lostKey).entries[2].tag;
const lostKeyJs = path.join(lostKey.out, 'migrations.js');
writeFileSync(
  lostKeyJs,
  readFileSync(lostKeyJs, 'utf8')
    .replace(`import m0002 from './${lostKeyTag}.sql';\n`, '')
    .replace(/,\s*m0002/, ''),
);
await emit('migrations-js-lost-key', ['Room'], [lostKey]);
await emit(
  'migrations-js-lost-key-fixed',
  ['Room'],
  [restored('migrations-js-lost-key-fixed', ['tx', 'u'])],
);

// migrations.js whose journal is an inline copy that lost its last entry, its keys and texts matching the journal.
const inline = copy(plain, 'migrations-js-inline-journal');
const shortJournal = readJournal(inline);
const inlineJs = path.join(inline.out, 'migrations.js');
writeFileSync(
  inlineJs,
  readFileSync(inlineJs, 'utf8').replace(
    "import journal from './meta/_journal.json';\n",
    `const journal = ${JSON.stringify({ ...shortJournal, entries: shortJournal.entries.slice(0, 2) })};\n`,
  ),
);
await emit('migrations-js-inline-journal', ['Room'], [inline]);
await emit(
  'migrations-js-inline-journal-fixed',
  ['Room'],
  [restored('migrations-js-inline-journal-fixed', ['tx', 'u'])],
);

// A listed class with no directory, and the fix: the base's directory back.
await emit('listed-no-directory', ['Room'], []);
await emit('listed-no-directory-fixed', ['Room'], [main]);

// A migration the post-step did not mark (a bare drizzle-kit generate), then regenerated from it through it.
const unmarked = generate(copy(base, 'unmarked'), ['t', 'u'], { mark: false });
await emit('unmarked', ['Room'], [unmarked]);
await emit('unmarked-fixed', ['Room'], [regenerated(unmarked, 1, 'unmarked-fixed', ['t', 'u'])]);

// The same planted case in a second class, beside a class that passes.
const lobby = tree('second-class', 'Lobby');
generate(lobby, ['t']);
await pause();
generate(lobby, ['t', 'u']);
setWhen(lobby, 1, (e) => e[0].when);
await emit('second-class', ['Room', 'Lobby'], [main, lobby]);

// A new class's empty migration set, as `add durable-object --class` renders it.
const empty = tree('empty-class');
mkdirSync(path.join(empty.out, 'meta'), { recursive: true });
writeJournal(empty, { version: '7', dialect: 'sqlite', entries: [] });
writeMigrationsJs(empty);
await emit('empty-class', ['Room'], [empty]);

rmSync(WORK, { recursive: true });
