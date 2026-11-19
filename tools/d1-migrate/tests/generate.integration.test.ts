/**
 * `d1-migrate generate` on real drizzle-kit output: every fixture under tests/fixtures is a
 * sequence of schema.ts files generated in turn by the pinned drizzle-kit with the template's
 * drizzle config. A rename is answered under a pseudo-terminal through the built CLI. Each real
 * shape runs once, under `ON DELETE cascade`; captured.unit.test.ts checks the other actions on
 * the captured SQL. Cases run concurrently, each in its own directory.
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  CREATE,
  RENAME,
  cleanupDbs,
  generateInProcess,
  generateUpTo,
  makeDb,
  nextSecond,
  runCli,
  step,
  treeHash,
  writeSchema,
  type Action,
  type Db,
  type DbOptions,
  type StepResult,
} from './helpers.js';

// Each case spawns drizzle-kit or wrangler, and the concurrent cases share a fleet slot's CPUs.
vi.setConfig({ testTimeout: 300_000 });

afterAll(cleanupDbs);

const FILLS =
  'Undo one of the two changes in schema.ts, run db:generate, redo it, run db:generate again.';
const HOW_TO = 'See "Referenced tables" in the D1 how-to.';
const fill = (t: string, c: string): string =>
  `  \`${t}\` is rebuilt and fills \`${c}\`, which it lacks before this migration`;
const referenced = (t: string, r: string): string =>
  `  \`${t}\` is rebuilt while \`${r}\` references it, which in D1 deletes or nulls their rows, or fails`;
const selfRef = (t: string): string =>
  `  \`${t}\` is rebuilt and references itself, which in D1 deletes or nulls its rows that reference another row, or fails`;
const keyFirst = (t: string, r: string): string[] => [
  `  \`${t}\` is rebuilt after \`${r}\` gains its key to it, which in D1 deletes or nulls their rows, or fails`,
  `Make the change that rebuilds \`${t}\` in one db:generate run and add \`${r}\`'s key in the next.`,
];
const dropped = (t: string, r: string): string[] => [
  `  \`${t}\` is dropped while \`${r}\` references it, which in D1 deletes or nulls their rows, or fails`,
  `Remove \`${r}\`'s key to \`${t}\`, or \`${r}\` itself, in one db:generate run and drop \`${t}\` in the next.`,
];

interface Case {
  name: string;
  fixture: string;
  step?: number;
  keys?: string[];
  /** The lines a refusal prints; absent when the migration is accepted. */
  refused?: string[];
}

function migrations(db: Db): string[] {
  return readdirSync(db.migrationsDir()).filter((f) => f.endsWith('.sql')).sort();
}

async function runCase(c: Case, action: Action, options: DbOptions = {}): Promise<{ db: Db; result: StepResult }> {
  const db = makeDb(options);
  const n = c.step ?? 2;
  await generateUpTo(db, c.fixture, n, action);
  const before = migrations(db);
  const result = await step(db, c.fixture, n, { action, keys: c.keys });
  if (c.refused) {
    // The whole refusal: its head, exactly the bad pairs named, and the ways out.
    const lines = result.output.split(/\r?\n/);
    const head = lines.findIndex((l) => /^d1-migrate: refused public\/migrations\/\S+\.sql$/.test(l));
    expect(head, result.output).toBeGreaterThanOrEqual(0);
    const end = lines.findIndex((l, i) => i > head && l.startsWith('Nothing was written for public.'));
    expect(lines.slice(head + 1, end)).toEqual(c.refused.filter((l) => l.startsWith('  ')));
    expect(lines[end]).toBe(['Nothing was written for public.', ...c.refused.filter((l) => !l.startsWith('  '))].join(' '));
    expect(result.code).toBe(1);
    expect(treeHash(db.schemaDir())).toEqual(result.before);
    if (result.calls !== -1) {
      // drizzle-kit did write the migration; the restore removed it.
      expect(Object.keys(result.written).length).toBe(before.length + 1);
    }
  } else {
    expect(result.code, result.output).toBe(0);
    const after = migrations(db);
    expect(after.length).toBe(before.length + 1);
    if (result.calls !== -1) {
      const added = after.find((f) => !before.includes(f)) ?? '';
      // Byte for byte as drizzle-kit wrote it.
      expect(readFileSync(path.join(db.migrationsDir(), added), 'utf8')).toBe(result.written[added]);
    }
  }
  return { db, result };
}

function cases(scope: string, list: Case[]): void {
  describe.concurrent(scope, () => {
    for (const c of list) {
      it(c.name, async () => {
        await runCase(c, 'cascade');
      });
    }
  });
}

cases('add with rebuild', [
  { name: 'add x and drop y not-null in one run', fixture: 'add-with-rebuild', refused: [fill('users', 'x'), FILLS] },
]);
cases('rename with rebuild', [
  { name: 'x renamed to z with a rebuild', fixture: 'rename-with-rebuild', keys: [RENAME], refused: [fill('users', 'z'), FILLS] },
]);
cases('create with rebuild', [
  { name: 'x dropped and z created with a rebuild', fixture: 'rename-with-rebuild', keys: [CREATE], refused: [fill('users', 'z'), FILLS] },
]);
cases('rebuild alone', [
  { name: 'not-null dropped', fixture: 'rebuild-not-null-dropped' },
  { name: 'default changed', fixture: 'rebuild-default-changed' },
  { name: 'type changed', fixture: 'rebuild-type-changed' },
  { name: 'foreign key added', fixture: 'rebuild-fk-added' },
  { name: 'check constraint added, ${t.col} form', fixture: 'rebuild-check-column' },
  { name: 'check constraint added, text form', fixture: 'rebuild-check-text' },
]);
cases('no rebuild', [
  { name: 'ADD', fixture: 'no-rebuild-add' },
  { name: 'RENAME COLUMN', fixture: 'no-rebuild-rename', keys: [RENAME] },
  { name: 'DROP COLUMN', fixture: 'no-rebuild-drop' },
]);
cases('drop with rebuild', [{ name: 'w dropped, y not-null dropped', fixture: 'drop-with-rebuild' }]);
cases('several tables', [
  { name: 'one bad of two', fixture: 'several-one-bad', refused: [fill('b', 'x'), FILLS] },
  { name: 'two bad of two', fixture: 'several-two-bad', refused: [fill('a', 'x'), fill('b', 'x'), FILLS] },
]);
cases('identifiers', [
  { name: 'keywords, a space, mixed case, <schema>__ and __new_ names rebuilt and present', fixture: 'identifiers' },
  {
    name: 'each added with a rebuild',
    fixture: 'identifiers',
    step: 3,
    refused: [
      // In the migration's block order.
      fill('analytics__events', 'x'),
      fill('orders__new_items', 'x'),
      fill('MixedCase', 'OtherCol'),
      fill('name', 'named'),
      fill('order', 'select'),
      fill('my table', 'last name'),
      FILLS,
    ],
  },
  { name: 'a rename that changes only case', fixture: 'case-only-rename', keys: [RENAME] },
]);
cases('first migration', [{ name: 'tables, a key and an index', fixture: 'first-migration', step: 1 }]);
cases('renamed table', [
  { name: 'renamed with a not-null set', fixture: 'renamed-table-alone', keys: [RENAME] },
  { name: 'renamed, a column added with a new check (ADD kept)', fixture: 'renamed-table-add-check', keys: [RENAME] },
  { name: 'renamed, a column renamed with a not-null set', fixture: 'renamed-table-rename-column', keys: [RENAME, RENAME] },
  { name: 'renamed, a column added with a not-null dropped (ADD lost)', fixture: 'renamed-table-add-lost', keys: [RENAME], refused: [fill('mother', 'x'), FILLS] },
  {
    name: 'renamed, an index added with a new check (CREATE INDEX before the rebuild)',
    fixture: 'renamed-table-index',
    keys: [RENAME],
    refused: [
      '  `mother` is rebuilt after `CREATE INDEX mother_n_idx`, and the rebuild drops that index',
      'Make the index change and the change that rebuilds mother in two db:generate runs.',
    ],
  },
  { name: 'renamed, an index dropped (DROP INDEX before the rebuild)', fixture: 'renamed-table-drop-index', keys: [RENAME] },
]);
cases('on that table', [{ name: 'case Q: a new child and its index before the parent rebuild', fixture: 'on-that-table' }]);
cases('referenced table', [
  { name: 'parent rebuilt under its child', fixture: 'referenced', refused: [referenced('parent', 'child'), HOW_TO] },
  { name: 'self-referencing table rebuilt', fixture: 'self-referencing', refused: [selfRef('node'), HOW_TO] },
  { name: 'SK: an existing column given a key to its own table', fixture: 'self-key', refused: [selfRef('node'), HOW_TO] },
  { name: 'X1: the child drops an index and gains its key', fixture: 'key-added-first-x1', refused: keyFirst('parent', 'child') },
  { name: 'X3: both set a not-null, the child sorting first', fixture: 'key-added-first-x3', refused: keyFirst('parent', 'child') },
  { name: 'a child rebuilt', fixture: 'child-rebuilt' },
  { name: 'GK: the parent block first, then the child gains its key', fixture: 'key-added-after-gk' },
  { name: 'X3a: the parent sorting first', fixture: 'key-added-after-x3a' },
  { name: 'T1: the child dropped before the parent rebuild', fixture: 'child-dropped-first-t1' },
  { name: 'KD: the child removes its key first', fixture: 'key-removed-first-kd' },
  { name: 'KDi: the child removes its key, the parent drops an index', fixture: 'key-removed-first-kdi' },
  { name: 'GK and T1 in one run', fixture: 'gk-t1-one-run' },
]);
cases('renamed referenced table', [
  { name: 'RN_P: parent renamed to mother with a not-null set', fixture: 'renamed-parent-rn-p', keys: [RENAME], refused: [referenced('mother', 'child'), HOW_TO] },
  { name: 'RN_C: child renamed to kid, both set a not-null', fixture: 'renamed-child-rn-c', keys: [RENAME], refused: [referenced('parent', 'kid'), HOW_TO] },
  { name: 'RN_Cb: child only renamed', fixture: 'renamed-child-rn-cb', keys: [RENAME], refused: [referenced('parent', 'kid'), HOW_TO] },
  { name: 'RNK: zchild renamed and given its key', fixture: 'renamed-child-key-rnk', keys: [RENAME], refused: keyFirst('aparent', 'zkid') },
  { name: 'SRb: a self-reference renamed and nothing else', fixture: 'renamed-self-srb', keys: [RENAME], refused: [selfRef('tree'), HOW_TO] },
  { name: 'RNG: parent renamed, a grandchild under child', fixture: 'renamed-grandparent-rng', keys: [RENAME], refused: [referenced('child', 'grandchild'), HOW_TO] },
]);
cases('dropped table', [
  { name: 'parent dropped while its child loses the key', fixture: 'dropped-still-referenced', refused: dropped('parent', 'child') },
  { name: 'parent and child dropped together', fixture: 'dropped-together' },
]);

describe.concurrent('pass-through', () => {
  it('a new table with an index is accepted; a run with no change writes nothing', async () => {
    await runCase({ name: 'new table', fixture: 'pass-through' }, 'cascade');
  });
  it('no schema change writes nothing and exits 0', async () => {
    const db = makeDb();
    await generateUpTo(db, 'pass-through', 2);
    const before = treeHash(db.schemaDir());
    const result = await generateInProcess(db);
    expect(result.code).toBe(0);
    expect(result.calls).toBe(1);
    expect(treeHash(db.schemaDir())).toEqual(before);
  });
});

describe.concurrent('no terminal', () => {
  it('a rename drizzle-kit cannot ask about fails, the tree unchanged', async () => {
    const db = makeDb();
    await generateUpTo(db, 'renamed-parent-rn-p', 2);
    await nextSecond(db);
    writeSchema(db, 'renamed-parent-rn-p', 2);
    const before = treeHash(db.schemaDir());
    const result = runCli(db, ['generate']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Error: Interactive prompts require a TTY terminal');
    const ours = result.stderr.slice(result.stderr.indexOf('d1-migrate: drizzle-kit failed for public'));
    expect(ours.split('\n').slice(0, 3)).toEqual([
      'd1-migrate: drizzle-kit failed for public',
      'Nothing was written for public.',
      'drizzle-kit asks whether a table or column was renamed: run db:generate in an interactive terminal.',
    ]);
    expect(treeHash(db.schemaDir())).toEqual(before);
  });
});

describe.concurrent('swallowed errors', () => {
  it('a merge-conflicted journal: drizzle-kit runs once, its SyntaxError passed through, exit 1', async () => {
    const db = makeDb();
    await generateUpTo(db, 'add-with-rebuild', 2);
    const journal = path.join(db.migrationsDir(), 'meta', '_journal.json');
    writeFileSync(journal, `<<<<<<< HEAD\n${readFileSync(journal, 'utf8')}=======\n>>>>>>> other\n`);
    await nextSecond(db);
    writeSchema(db, 'no-rebuild-add', 2);
    const before = treeHash(db.schemaDir());
    const result = await generateInProcess(db);
    expect(result.code).toBe(1);
    expect(result.calls).toBe(1);
    expect(result.drizzleStderr).toMatch(/^SyntaxError: /m);
    expect(result.output).toBe('d1-migrate: drizzle-kit failed for public\nNothing was written for public.');
    expect(treeHash(db.schemaDir())).toEqual(before);
  });
  it('a malformed previous snapshot: drizzle-kit writes nothing, exit 0; d1-migrate check exits 1', async () => {
    const db = makeDb();
    await generateUpTo(db, 'no-rebuild-add', 2);
    const meta = path.join(db.migrationsDir(), 'meta');
    const snapshot = path.join(meta, readdirSync(meta).filter((f) => !f.startsWith('_')).sort()[0] ?? '');
    const parsed = JSON.parse(readFileSync(snapshot, 'utf8')) as { dialect: unknown };
    parsed.dialect = 42;
    writeFileSync(snapshot, JSON.stringify(parsed, null, 2));
    await nextSecond(db);
    writeSchema(db, 'no-rebuild-add', 2);
    const before = treeHash(db.schemaDir());
    const result = await generateInProcess(db);
    expect(result.code).toBe(0);
    expect(treeHash(db.schemaDir())).toEqual(before);
    expect(runCli(db, ['check']).code).toBe(1);
  });
});

describe.concurrent('config variants', () => {
  for (const options of [{ prefix: 'index' as const }, { breakpoints: false }]) {
    const label = JSON.stringify(options);
    it(`${label}: an add with rebuild is refused`, async () => {
      const db = makeDb(options);
      await generateUpTo(db, 'add-with-rebuild', 2);
      const result = await step(db, 'add-with-rebuild', 2);
      expect(result.code).toBe(1);
      expect(result.output).toContain(fill('users', 'x'));
      expect(treeHash(db.schemaDir())).toEqual(result.before);
    });
    it(`${label}: a rebuild alone is accepted`, async () => {
      const db = makeDb(options);
      await generateUpTo(db, 'rebuild-not-null-dropped', 2);
      const result = await step(db, 'rebuild-not-null-dropped', 2);
      expect(result.code, result.output).toBe(0);
      expect(migrations(db)).toHaveLength(2);
    });
  }
});

/** A hand-written migration after the last generated one: an entry and a .sql, no snapshot. */
function appendHandWritten(db: Db): void {
  const journalPath = path.join(db.migrationsDir(), 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const idx = journal.entries.length;
  const tag = `${String(idx).padStart(4, '0')}_hand_written`;
  journal.entries.push({ idx, version: '6', when: Date.now(), tag, breakpoints: true });
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  writeFileSync(path.join(db.migrationsDir(), `${tag}.sql`), "INSERT INTO `users` (`name`, `y`) VALUES ('seed', 'seed');\n");
}

describe.concurrent('entries without snapshots', () => {
  it('gco-iam shape: an add with rebuild is refused', async () => {
    const db = makeDb({ prefix: 'index' });
    await generateUpTo(db, 'add-with-rebuild', 2);
    appendHandWritten(db);
    const result = await step(db, 'add-with-rebuild', 2);
    expect(result.code).toBe(1);
    expect(result.output).toContain(fill('users', 'x'));
    expect(treeHash(db.schemaDir())).toEqual(result.before);
  });
  it('gco-iam shape: a rebuild alone is accepted', async () => {
    const db = makeDb({ prefix: 'index' });
    await generateUpTo(db, 'rebuild-not-null-dropped', 2);
    appendHandWritten(db);
    const result = await step(db, 'rebuild-not-null-dropped', 2);
    expect(result.code, result.output).toBe(0);
  });
});

describe.concurrent('unnamed snapshot', () => {
  for (const prefix of ['timestamp', 'index'] as const) {
    it(`${prefix}: an undone migration's snapshot is refused before drizzle-kit runs`, async () => {
      const db = makeDb({ prefix });
      await generateUpTo(db, 'unnamed-snapshot', 3); // steps 1 and 2: users, then ADD y
      // Undo step 2 by deleting its .sql and journal entry; its snapshot stays.
      const journalPath = path.join(db.migrationsDir(), 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
      const undone = journal.entries.pop();
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));
      rmSync(path.join(db.migrationsDir(), `${undone?.tag ?? ''}.sql`));
      const snapshot = `${String(undone?.tag).split('_')[0]}_snapshot.json`;
      const message = [
        `d1-migrate: \`meta/${snapshot}\` belongs to no migration, and db:generate diffs against it`,
        'Nothing was written for public. Delete that snapshot or restore its migration, then run db:generate again.',
      ].join('\n');

      // schema.ts unchanged since the undo
      let before = treeHash(db.schemaDir());
      let result = await generateInProcess(db);
      expect(result).toMatchObject({ code: 1, calls: 0, output: message });
      expect(treeHash(db.schemaDir())).toEqual(before);

      // schema.ts changed (ADD z)
      await nextSecond(db);
      writeSchema(db, 'unnamed-snapshot', 3);
      before = treeHash(db.schemaDir());
      result = await generateInProcess(db);
      expect(result).toMatchObject({ code: 1, calls: 0, output: message });
      expect(treeHash(db.schemaDir())).toEqual(before);

      // With the snapshot deleted too, the next run writes the undone change and the new one.
      rmSync(path.join(db.migrationsDir(), 'meta', snapshot));
      result = await generateInProcess(db);
      expect(result.code, result.output).toBe(0);
      const added = Object.values(result.written).find((sql) => sql.includes('ADD `y`')) ?? '';
      expect(added).toContain('ALTER TABLE `users` ADD `y` text;');
      expect(added).toContain('ALTER TABLE `users` ADD `z` text;');
    });
  }
  it('with schema.ts unchanged, deleting the snapshot too writes ADD y alone', async () => {
    const db = makeDb();
    await generateUpTo(db, 'unnamed-snapshot', 3);
    const journalPath = path.join(db.migrationsDir(), 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
    const undone = journal.entries.pop();
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    rmSync(path.join(db.migrationsDir(), `${undone?.tag ?? ''}.sql`));
    rmSync(path.join(db.migrationsDir(), 'meta', `${String(undone?.tag).split('_')[0]}_snapshot.json`));
    await nextSecond(db);
    const result = await generateInProcess(db);
    expect(result.code, result.output).toBe(0);
    expect(Object.values(result.written).some((s) => s.trim() === 'ALTER TABLE `users` ADD `y` text;')).toBe(true);
  });
});
