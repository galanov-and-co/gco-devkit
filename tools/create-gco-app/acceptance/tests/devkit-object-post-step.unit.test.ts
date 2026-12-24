/**
 * The object post-step (`templates/components/worker/durable-object/scripts/object-post-step.mjs`) on migrations
 * drizzle-kit 0.31.11 wrote.
 *
 * WHAT. Each case runs the template's post-step, imported in place, on a captured class directory: drizzle-kit's
 * `.sql`, snapshots and journal under `<case>/kit/`, the class's `withoutRowid` in `<case>/case.json`. The cases the
 * vitest pool applies in an object live beside the host template's pool test (`tests/fixtures/post-step/`), each
 * with the post-step's committed output under `post/`; this file regenerates every one and fails on a difference, so
 * the pool applies what the current code writes. The refused and Node-only cases live in
 * `acceptance/fixtures/object-post-step/`, where `capture.mjs` writes both sets.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing. It cannot live in the template tree: the
 * post-step imports `drizzle-kit/api`, which the Workers pool does not load.
 */

import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const TEMPLATE = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/worker/durable-object',
);
const SCRIPT = path.join(TEMPLATE, 'scripts/object-post-step.mjs');
const POOL_CASES = path.join(TEMPLATE, 'tests/fixtures/post-step');
const UNIT_CASES = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/acceptance/fixtures/object-post-step',
);
const LABEL = 'drizzle/Tenant';

interface Statement {
  kind: string;
  text: string;
}
interface PostStep {
  MARK: string;
  PostStepRefusal: new (lines: string[]) => Error & { lines: string[] };
  postStepClass(input: { dir: string; withoutRowid?: string[]; label?: string }): Promise<string[]>;
  replayDrops(statements: Statement[], previous: unknown): string[];
  classify(raw: string): Statement;
}

const postStep = (await import(pathToFileURL(SCRIPT).href)) as PostStep;
const { splitStatements } = (await import('@galanov-and-co/d1-migrate/rebuild-guard')) as {
  splitStatements: (sql: string, breakpoints: boolean) => string[];
};

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** The case's directory: a pool case when it has `post/`, a unit case otherwise. */
function caseDir(name: string): string {
  const pool = path.join(POOL_CASES, name);
  return existsSync(pool) ? pool : path.join(UNIT_CASES, name);
}

/** A copy of the case's `kit/` in a scratch directory, and the case's `withoutRowid`. */
function copyCase(name: string): { dir: string; withoutRowid: string[] } {
  const from = caseDir(name);
  const dir = mkdtempSync(path.join(tmpdir(), `post-step-${name}-`));
  scratch.push(dir);
  cpSync(path.join(from, 'kit'), dir, { recursive: true });
  const { withoutRowid } = JSON.parse(readFileSync(path.join(from, 'case.json'), 'utf8')) as {
    withoutRowid: string[];
  };
  return { dir, withoutRowid };
}

/** Each `.sql` in a directory, by file name. */
function sqlFiles(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort()
      .map((file) => [file, readFileSync(path.join(dir, file), 'utf8')]),
  );
}

/** The post-step on a copy of the case: the directory and its `.sql` files after it. */
async function run(
  name: string,
  withoutRowid?: string[],
): Promise<{ dir: string; sql: Record<string, string> }> {
  const copy = copyCase(name);
  await postStep.postStepClass({
    dir: copy.dir,
    withoutRowid: withoutRowid ?? copy.withoutRowid,
    label: LABEL,
  });
  return { dir: copy.dir, sql: sqlFiles(copy.dir) };
}

/** The last migration's text the post-step writes for the case. */
async function last(name: string): Promise<string> {
  const { sql } = await run(name);
  return Object.values(sql).at(-1) ?? '';
}

/** The refusal's lines for the case, failing when it is accepted. */
async function refusal(name: string, withoutRowid?: string[]): Promise<string> {
  const copy = copyCase(name);
  const before = sqlFiles(copy.dir);
  const error = await postStep
    .postStepClass({ dir: copy.dir, withoutRowid: withoutRowid ?? copy.withoutRowid, label: LABEL })
    .then(
      () => undefined,
      (caught: unknown) => caught,
    );
  expect(error, `${name} was accepted`).toBeInstanceOf(postStep.PostStepRefusal);
  expect(sqlFiles(copy.dir), `${name}: a refusal writes nothing`).toEqual(before);
  return (error as Error).message;
}

const poolCases = readdirSync(POOL_CASES).sort();

/** The raw statements drizzle-kit wrote in the case's last migration, classified. */
function kitStatements(name: string): Statement[] {
  const kit = path.join(caseDir(name), 'kit');
  const files = Object.entries(sqlFiles(kit));
  const [, text] = files.at(-1) ?? ['', ''];
  return splitStatements(text, true).map((s) => postStep.classify(s));
}

/** The snapshot before the case's last migration. */
function previousSnapshot(name: string): unknown {
  const meta = path.join(caseDir(name), 'kit', 'meta');
  const snapshots = readdirSync(meta)
    .filter((f) => f.endsWith('_snapshot.json'))
    .sort();
  return JSON.parse(readFileSync(path.join(meta, snapshots.at(-2) ?? ''), 'utf8'));
}

describe('the committed post-step outputs', () => {
  it('has pool cases to regenerate', () => {
    expect(poolCases.length).toBeGreaterThan(40);
  });

  it.each(poolCases)('%s: the post-step writes its committed post/ output', async (name) => {
    const { sql } = await run(name);
    expect(sql).toEqual(sqlFiles(path.join(POOL_CASES, name, 'post')));
  });
});

describe('STRICT and WITHOUT ROWID', () => {
  it('adds STRICT to a first migration and to a __new_ rebuild', async () => {
    const { sql } = await run('strict-rebuild');
    const [first, rebuild] = Object.values(sql);
    expect(first).toMatch(/CREATE TABLE `example__item` \([\s\S]*\) STRICT;/);
    expect(rebuild).toMatch(/CREATE TABLE `__new_example__item` \([\s\S]*\) STRICT;/);
    for (const text of Object.values(sql)) {
      const creates = text.match(/CREATE TABLE[\s\S]*?\)( WITHOUT ROWID,)? STRICT;/g) ?? [];
      expect(creates.length).toBe((text.match(/CREATE TABLE/g) ?? []).length);
    }
  });

  it('keeps WITHOUT ROWID on a listed table rebuilt by drizzle-kit', async () => {
    expect(await last('without-rowid')).toMatch(
      /CREATE TABLE `__new_kv` \([\s\S]*\) WITHOUT ROWID, STRICT;/,
    );
  });

  it('refuses a listed table the snapshot lacks', async () => {
    expect(await refusal('strict-first', ['nope'])).toContain('`nope`');
  });

  it.each([
    ['numeric', '`price`.`amount` has type `numeric`'],
    ['custom-type', '`doc`.`body` has type `jsonb`'],
    ['text-length', '`word`.`w` has type `text(20)`'],
  ])('refuses %s, naming the table and column', async (name, line) => {
    expect(await refusal(name)).toContain(line);
  });
});

describe('the mark, the PRAGMA pair and the fill lists', () => {
  it('drops the PRAGMA foreign_keys pair and marks the first line of every output', () => {
    for (const name of poolCases) {
      for (const text of Object.values(sqlFiles(path.join(POOL_CASES, name, 'post')))) {
        expect(text.split('\n', 1)[0], name).toBe(postStep.MARK);
        expect(text, name).not.toMatch(/PRAGMA/i);
      }
      for (const snapshot of readdirSync(path.join(POOL_CASES, name, 'kit', 'meta'))) {
        expect(
          readFileSync(path.join(POOL_CASES, name, 'kit', 'meta', snapshot), 'utf8'),
        ).not.toContain('gco:');
      }
    }
  });

  it('quotes every fill list with backticks and fills no generated column', async () => {
    for (const name of poolCases) {
      for (const text of Object.values(sqlFiles(path.join(POOL_CASES, name, 'post')))) {
        for (const insert of text.match(/INSERT INTO[^;]*;/g) ?? [])
          expect(insert, name).not.toContain('"');
      }
    }
    expect(await last('generated-column')).toContain(
      'INSERT INTO `__new_parent`(`id`, `n`) SELECT `id`, `n` FROM `parent`',
    );
  });
});

describe('each migration once', () => {
  it('a second run changes nothing', async () => {
    const { dir, sql } = await run('referenced-cascade');
    expect(await postStep.postStepClass({ dir, label: LABEL })).toEqual([]);
    expect(sqlFiles(dir)).toEqual(sql);
  });

  it('a later migration that adds a child and an index leaves the earlier rewritten one unchanged', async () => {
    const copy = copyCase('later-child');
    const journalPath = path.join(copy.dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: { tag: string }[] };
    const third = journal.entries.pop();
    writeFileSync(journalPath, JSON.stringify(journal));
    const thirdSql = path.join(copy.dir, `${third?.tag}.sql`);
    const thirdText = readFileSync(thirdSql, 'utf8');
    rmSync(thirdSql);

    await postStep.postStepClass({ dir: copy.dir, label: LABEL });
    const second = sqlFiles(copy.dir);
    expect(Object.values(second).at(-1)).toContain('`__new_');

    writeFileSync(thirdSql, thirdText);
    journal.entries.push(third!);
    writeFileSync(journalPath, JSON.stringify(journal));
    expect(await postStep.postStepClass({ dir: copy.dir, label: LABEL })).toEqual([third?.tag]);
    const after = sqlFiles(copy.dir);
    for (const [file, text] of Object.entries(second)) expect(after[file], file).toBe(text);
  });

  it('refuses an entry whose snapshot is missing, naming it', async () => {
    const copy = copyCase('strict-rebuild');
    rmSync(path.join(copy.dir, 'meta', '0001_snapshot.json'));
    await expect(postStep.postStepClass({ dir: copy.dir, label: LABEL })).rejects.toThrow(
      /refused drizzle\/Tenant\/0001_\w+\.sql: its snapshot meta\/0001_snapshot\.json is missing/,
    );
  });
});

describe('a trigger added by hand', () => {
  const BREAK = '--> statement-breakpoint';
  const kitFiles = sqlFiles(path.join(caseDir('trigger'), 'kit'));
  const [file, kitText] = Object.entries(kitFiles).at(-1) ?? ['', ''];
  const cut = kitText.lastIndexOf(BREAK);
  const written = kitText.slice(0, cut);
  const trigger = kitText.slice(cut + BREAK.length).trim();
  const statement = trigger.replace(/;$/, '');

  /** The post-step on the `trigger` case with `text` as its last migration, `breakpoints` its journal's value. */
  async function runWith(text: string, breakpoints = true): Promise<{ dir: string; text: string }> {
    const { dir } = copyCase('trigger');
    writeFileSync(path.join(dir, file), text);
    const journalPath = path.join(dir, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { breakpoints: boolean }[];
    };
    journal.entries.at(-1)!.breakpoints = breakpoints;
    writeFileSync(journalPath, JSON.stringify(journal));
    await postStep.postStepClass({ dir, label: LABEL });
    return { dir, text: sqlFiles(dir)[file] ?? '' };
  }

  const plain = written.replaceAll(BREAK, '');
  it.each([
    ['first', `${trigger}\n${BREAK}\n${written}`, true],
    ['in the chunk of another statement', `${written}\n${trigger}`, true],
    ['last, with no `;` after its END', `${written}${BREAK}\n${statement}`, true],
    ['with a comment before it', `${written}${BREAK}\n-- counts; members\n${trigger}`, true],
    ['in a file with no breakpoints', `${trigger}\n${plain}`, false],
  ])('is kept as written after every other statement: %s', async (_where, text, breakpoints) => {
    const out = (await runWith(text, breakpoints)).text;
    const { text: without } = await runWith(breakpoints ? written : plain, breakpoints);
    const comment = text.includes('-- counts') ? '-- counts; members\n' : '';
    const between = breakpoints ? `${BREAK}\n` : '\n';
    expect(out).toBe(`${without.trimEnd()}${between}${comment}${statement};\n`);
  });

  it('may be alone in a custom migration, and replace an older one', async () => {
    const header = '-- Custom SQL migration file, put your code below! --\n';
    const drop = 'DROP TRIGGER IF EXISTS `member_added`';
    expect((await runWith(`${header}${drop};\n${trigger}\n`)).text).toBe(
      `${postStep.MARK}\n${header}${drop};${BREAK}\n${statement};\n`,
    );
  });

  it('is dropped before every other statement', async () => {
    const out = (await runWith(`${written}${BREAK}\nDROP TRIGGER \`old\`;`)).text;
    expect(out.startsWith(`${postStep.MARK}\nDROP TRIGGER \`old\`;${BREAK}\n`)).toBe(true);
  });

  it('is left as it is by a second run', async () => {
    const { dir, text } = await runWith(kitText);
    expect(await postStep.postStepClass({ dir, label: LABEL })).toEqual([]);
    expect(sqlFiles(dir)[file]).toBe(text);
  });

  it.each([
    ['no END', trigger.slice(0, trigger.lastIndexOf('END;'))],
    ['a breakpoint in its body', trigger.replace('  UPDATE', `${BREAK}\n  UPDATE`)],
  ])('is refused with %s, naming it', async (_what, text) => {
    await expect(runWith(`${written}${BREAK}\n${text}`)).rejects.toThrow(
      /a trigger's body does not end with `; END`: CREATE TRIGGER `member_added`/,
    );
  });

  it('is refused with ROLLBACK, which breaks the object, unless its migration was already processed', async () => {
    const text = trigger.replace('  UPDATE', "  SELECT RAISE(ROLLBACK, 'no');\n  UPDATE");
    await expect(runWith(text)).rejects.toThrow(
      /the trigger `member_added` uses ROLLBACK, .* use ABORT/,
    );
    const processed = `${postStep.MARK}\n${text}\n`;
    expect((await runWith(processed)).text).toBe(processed);
  });
});

describe('a migration after a trigger', () => {
  interface LaterSnapshot {
    tables: Record<string, { name: string }>;
    _meta: { tables: Record<string, string> };
  }
  /** One more migration: its SQL, and what it changes in the snapshot. */
  interface Later {
    readonly sql: string;
    readonly change?: (snapshot: LaterSnapshot) => void;
  }

  /** The post-step on `steps`, added to the processed `trigger` case; answers with the tags it wrote. */
  async function runLater(steps: readonly Later[]): Promise<string[]> {
    const { dir } = await run('trigger');
    const meta = (file: string) => path.join(dir, 'meta', file);
    const journal = JSON.parse(readFileSync(meta('_journal.json'), 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    const snapshot = JSON.parse(readFileSync(meta('0001_snapshot.json'), 'utf8')) as LaterSnapshot;
    for (const { sql, change } of steps) {
      const idx = journal.entries.length;
      snapshot._meta.tables = {};
      change?.(snapshot);
      writeFileSync(path.join(dir, `000${idx}_later.sql`), sql);
      writeFileSync(meta(`000${idx}_snapshot.json`), JSON.stringify(snapshot));
      journal.entries.push({ idx, tag: `000${idx}_later` });
    }
    writeFileSync(meta('_journal.json'), JSON.stringify(journal));
    return postStep.postStepClass({ dir, label: LABEL });
  }

  /** drizzle-kit's rebuild of a table of two columns: `id` and `column`. */
  const rebuild = (table: string, column = 'line'): Later => ({
    sql: [
      `CREATE TABLE \`__new_${table}\` (\`id\` integer PRIMARY KEY NOT NULL, \`${column}\` text)`,
      `INSERT INTO \`__new_${table}\`("id", "${column}") SELECT "id", "${column}" FROM \`${table}\``,
      `DROP TABLE \`${table}\``,
      `ALTER TABLE \`__new_${table}\` RENAME TO \`${table}\``,
    ].join(';--> statement-breakpoint\n'),
  });
  const rename = (from: string, to: string): Later => ({
    sql: `ALTER TABLE \`${from}\` RENAME TO \`${to}\`;`,
    change: ({ tables, _meta }) => {
      tables[to] = { ...tables[from]!, name: to };
      delete tables[from];
      _meta.tables[`"${from}"`] = `"${to}"`;
    },
  });
  const dropTable = (table: string): Later => ({
    sql: `DROP TABLE \`${table}\`;`,
    change: ({ tables }) => delete tables[table],
  });
  const dropTrigger: Later = { sql: 'DROP TRIGGER IF EXISTS member_added;' };
  const createTrigger: Later = {
    sql: 'CREATE TRIGGER IF NOT EXISTS `member_added` AFTER INSERT ON member BEGIN\n  DELETE FROM log;\nEND;',
  };

  it.each<[string, readonly Later[], string]>([
    ['the table it is on', [rebuild('member', 'role')], 'member'],
    ['that table, renamed since', [rename('member', 'kin'), rebuild('kin', 'role')], 'kin'],
    ['a table its body names', [rebuild('log')], 'log'],
    ['that one, renamed since', [rename('log', 'journal'), rebuild('journal')], 'journal'],
    ['that one, the trigger created again', [dropTrigger, createTrigger, rebuild('log')], 'log'],
  ])('is refused when it rebuilds %s', async (_what, steps, table) => {
    await expect(runLater(steps)).rejects.toThrow(
      `\`${table}\` is rebuilt while the trigger \`member_added\` names it`,
    );
  });

  it.each<[string, readonly Later[]]>([
    ['dropped in a migration before it', [dropTrigger, rebuild('log'), createTrigger]],
    ['dropped in the same one', [{ sql: `${dropTrigger.sql}\n${rebuild('log').sql}` }]],
    ['gone with its table', [dropTable('member'), rebuild('log')]],
  ])('may rebuild the table once the trigger is %s', async (_what, steps) => {
    expect(await runLater(steps)).toHaveLength(steps.length);
  });

  it('is refused when it drops a table the body names', async () => {
    await expect(runLater([dropTable('log')])).rejects.toThrow(
      '`log` is dropped while the trigger `member_added` names it',
    );
  });

  it.each<[string, readonly Later[]]>([
    ['the trigger is dropped', [dropTrigger, dropTable('log')]],
    ["the trigger's own table is gone", [dropTable('member'), dropTable('log')]],
  ])('may drop that table once %s', async (_what, steps) => {
    expect(await runLater(steps)).toHaveLength(steps.length);
  });
});

describe('the fill check from d1-migrate', () => {
  it('imports checkFills from @galanov-and-co/d1-migrate/rebuild-guard; no copy exists in the templates', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toMatch(
      /import \{[^}]*\bcheckFills\b[^}]*\} from '@galanov-and-co\/d1-migrate\/rebuild-guard';/,
    );
    const templates = path.join(DEVKIT_ROOT, 'tools/create-gco-app/templates');
    const copies = readdirSync(templates, { recursive: true, encoding: 'utf8' }).filter((file) => {
      const full = path.join(templates, file);
      return (
        /\.(m?[jt]s|eta)$/.test(file) &&
        /function\s+checkFills\b|checkFills\s*=/.test(readFileSync(full, 'utf8'))
      );
    });
    expect(copies).toEqual([]);
  });

  it.each([
    ['rebuild-add-column', '`users` is rebuilt and fills `x`'],
    ['rebuild-rename-column', '`users` is rebuilt and fills `z`'],
    ['renamed-add-lost', '`mother` is rebuilt and fills `x`'],
    ['renamed-index', '`mother` is rebuilt after `CREATE INDEX mother_n_idx`'],
  ])('refuses %s, naming the table and column or statement', async (name, line) => {
    const message = await refusal(name);
    expect(message).toContain(line);
    expect(message).toContain('Split the change across two db:generate runs');
  });

  it.each(['renamed-drop-index', 'renamed-add-check', 'renamed-rename-column'])(
    'accepts %s, the renamed table rebuilt',
    async (name) => {
      expect(await last(name)).toContain('`__new_');
    },
  );

  it('accepts case Q: a new child and its index before the rebuild, the rebuild rewritten', async () => {
    const text = await last('case-q');
    expect(text).toContain('REFERENCES `__new_parent`(`id`)');
    expect(text.indexOf('CREATE INDEX `child_pid_idx`')).toBeLessThan(
      text.indexOf('CREATE TABLE `__new_parent`'),
    );
  });
});

describe('the foreign-key rewrite', () => {
  it.each(['cascade', 'set-null', 'no-action'])(
    'rebuilds the child of a rebuilt parent (%s): parents filled first, leaves dropped first',
    async (action) => {
      const text = await last(`referenced-${action}`);
      const at = (needle: string) => text.indexOf(needle);
      expect(text).toContain('REFERENCES `__new_parent`(`id`)');
      expect(at('INSERT INTO `__new_parent`')).toBeLessThan(at('INSERT INTO `__new_child`'));
      expect(at('DROP TABLE `child`')).toBeLessThan(at('DROP TABLE `parent`'));
      expect(at('DROP TABLE `parent`')).toBeLessThan(at('RENAME TO `parent`'));
    },
  );

  it.each([
    'self-referencing-cascade',
    'grandchild-cascade',
    'key-added-first-x3',
    'added-column-then-rebuild',
  ])('%s is rewritten', async (name) => {
    expect(await last(name)).toMatch(/REFERENCES `__new_\w+`\(`id`\)/);
  });

  it('drops a referenced dropped table after the rebuild that removes the reference', async () => {
    const text = await last('dropped-parent-cascade');
    expect(text.indexOf('DROP TABLE `parent`')).toBeGreaterThan(text.indexOf('RENAME TO `child`'));
  });

  it.each(['cascade', 'set-null'])(
    'adds the snapshot actions to an added key column (%s)',
    async (action) => {
      expect(await last(`add-key-column-${action}`)).toContain(
        `REFERENCES parent(id) ON UPDATE no action ON DELETE ${action.replace('-', ' ')};`,
      );
    },
  );

  it('moves a new view after the rewrite', async () => {
    const text = await last('new-view');
    expect(text.indexOf('CREATE VIEW')).toBeGreaterThan(text.lastIndexOf('RENAME TO'));
  });

  it.each([
    ['cycle', '`a`, `b` reference each other'],
    ['non-pk-key', '`child` references `parent`(code), not its primary key'],
    ['view-rebuild', '`parent` is rebuilt while the view `parent_named` reads it'],
    [
      'dropped-references-rebuilt',
      '`mid` is dropped while a surviving table references it, and it references `parent`',
    ],
  ])('refuses %s, naming the tables or view', async (name, line) => {
    expect(await refusal(name)).toContain(line);
  });
});

describe('the replay check', () => {
  it.each([
    ['dropped-parent-no-action', '`parent` is dropped while `child` references it'],
    ['renamed-child-parent-dropped', '`parent` is dropped while `kid` references it'],
  ])("refuses drizzle-kit's own order for %s, naming the tables", (name, line) => {
    expect(postStep.replayDrops(kitStatements(name), previousSnapshot(name))).toEqual([
      expect.stringContaining(line),
    ]);
  });

  it.each([
    'dropped-parent-no-action',
    'renamed-child-parent-dropped',
    'dropped-together-no-action',
  ])('passes the order the post-step writes for %s', (name) => {
    const text = Object.values(sqlFiles(path.join(POOL_CASES, name, 'post'))).at(-1) ?? '';
    const statements = splitStatements(text.slice(text.indexOf('\n') + 1), true).map((s) =>
      postStep.classify(s),
    );
    expect(postStep.replayDrops(statements, previousSnapshot(name))).toEqual([]);
  });
});
