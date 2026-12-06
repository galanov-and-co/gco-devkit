/**
 * The host's `db:generate` (`templates/components/worker/durable-object/scripts/db-generate.mjs`) leaves a class's
 * migrations directory as it found it whenever it refuses (Phase 28, step 28.2).
 *
 * WHAT. Scope "restore": a post-step refusal of each kind, a drizzle-kit run that exits non-zero and one that exits 0
 * with an error line on stderr each leave the class's directory byte for byte as it was (its path list and each
 * path's sha256), with the exit the plan states; a run whose stderr holds only a warning keeps its migration, marked;
 * one refusal is followed by the two runs its message names, with the real drizzle-kit. Scope "unnamed snapshot": a
 * class whose last snapshot no journal entry names is refused before drizzle-kit runs, and a conflicted journal is
 * refused by the stderr rule.
 *
 * HOW. The template's `dbGenerate` is imported in place and run on a class directory in a scratch host, with the
 * runner injected: a stand-in that writes a captured drizzle-kit migration (its `.sql`, snapshot, journal entry and
 * `migrations.js`) from the post-step's fixtures and exits as the case says, or the script's own `runDrizzleKit`
 * over create-gco-app's drizzle-kit 0.31.11, linked into the scratch host as its `node_modules`.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing; the Workers pool cannot spawn drizzle-kit.
 */

import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';

const TEMPLATE = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/worker/durable-object',
);
const POOL_CASES = path.join(TEMPLATE, 'tests/fixtures/post-step');
const UNIT_CASES = path.join(PACKAGE_ROOT, 'acceptance/fixtures/object-post-step');
const CLASS = 'Tenant';

interface Run {
  status: number;
  stderr: string;
}
type Runner = (run: { cwd: string; config: string }) => Promise<Run>;
interface DbGenerate {
  ERROR_LINE: RegExp;
  runDrizzleKit: Runner;
  dbGenerate(options: {
    hostDir: string;
    classes: readonly string[];
    runDrizzleKit?: Runner;
    writeError?: (text: string) => void;
    writeOut?: (text: string) => void;
  }): Promise<number>;
}
interface PostStep {
  MARK: string;
  postStepClass(input: { dir: string; withoutRowid?: string[]; label?: string }): Promise<string[]>;
}

const generate = (await import(
  pathToFileURL(path.join(TEMPLATE, 'scripts/db-generate.mjs')).href
)) as DbGenerate;
const postStep = (await import(
  pathToFileURL(path.join(TEMPLATE, 'scripts/object-post-step.mjs')).href
)) as PostStep;

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Journal {
  entries: { idx: number; tag: string; when: number; breakpoints: boolean; version: string }[];
}

/** A scratch host: `drizzle/Tenant.config.ts`, the class directory, and create-gco-app's `node_modules` linked in. */
function scratchHost(withoutRowid: string[] = []): { host: string; dir: string } {
  const host = mkdtempSync(path.join(tmpdir(), 'db-generate-'));
  scratch.push(host);
  symlinkSync(path.join(PACKAGE_ROOT, 'node_modules'), path.join(host, 'node_modules'));
  mkdirSync(path.join(host, 'drizzle'));
  writeFileSync(
    path.join(host, 'drizzle', `${CLASS}.config.ts`),
    [
      `export default { dialect: 'sqlite', driver: 'durable-sqlite', schema: './schema.ts', out: './drizzle/${CLASS}' };`,
      `export const withoutRowid: string[] = ${JSON.stringify(withoutRowid)};`,
      '',
    ].join('\n'),
  );
  return { host, dir: path.join(host, 'drizzle', CLASS) };
}

/** drizzle-kit's `migrations.js` for a journal. */
function migrationsJs(journal: Journal): string {
  const tags = journal.entries.map((e) => e.tag);
  const keys = tags.map((tag) => `m${tag.split('_')[0]}`);
  return [
    "import journal from './meta/_journal.json';",
    ...tags.map((tag, i) => `import ${keys[i]} from './${tag}.sql';`),
    '',
    `  export default {\n    journal,\n    migrations: {\n      ${keys.join(',\n')}\n    }\n  }\n  `,
  ].join('\n');
}

const readJournal = (dir: string): Journal =>
  JSON.parse(readFileSync(path.join(dir, 'meta', '_journal.json'), 'utf8')) as Journal;
const writeJournal = (dir: string, journal: Journal): void => {
  writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  writeFileSync(path.join(dir, 'migrations.js'), migrationsJs(journal));
};
const snapshotOf = (tag: string): string => `${tag.split('_')[0]}_snapshot.json`;

/** The case's captured drizzle-kit directory. */
function kitOf(name: string): string {
  const pool = path.join(POOL_CASES, name, 'kit');
  return existsSync(pool) ? pool : path.join(UNIT_CASES, name, 'kit');
}

/**
 * A class directory holding every entry of the case but its last, post-stepped as `db:generate` leaves them, and the
 * stand-in that writes the last entry as drizzle-kit does, prints `stderr` and exits `status`.
 */
async function caseHost(
  name: string,
  stderr = '',
  status = 0,
): Promise<{ host: string; dir: string; runner: Runner; calls: () => number }> {
  const kit = kitOf(name);
  const withoutRowid = (
    JSON.parse(readFileSync(path.join(kit, '..', 'case.json'), 'utf8')) as {
      withoutRowid: string[];
    }
  ).withoutRowid;
  const { host, dir } = scratchHost(withoutRowid);
  const full = readJournal(kit);
  const lastEntry = full.entries.at(-1)!;
  mkdirSync(path.join(dir, 'meta'), { recursive: true });
  const earlier: Journal = { ...full, entries: full.entries.slice(0, -1) };
  for (const entry of earlier.entries) {
    cpSync(path.join(kit, `${entry.tag}.sql`), path.join(dir, `${entry.tag}.sql`));
    cpSync(
      path.join(kit, 'meta', snapshotOf(entry.tag)),
      path.join(dir, 'meta', snapshotOf(entry.tag)),
    );
  }
  writeJournal(dir, earlier);
  await postStep.postStepClass({ dir, withoutRowid });
  let count = 0;
  const runner: Runner = () => {
    count++;
    cpSync(path.join(kit, `${lastEntry.tag}.sql`), path.join(dir, `${lastEntry.tag}.sql`));
    cpSync(
      path.join(kit, 'meta', snapshotOf(lastEntry.tag)),
      path.join(dir, 'meta', snapshotOf(lastEntry.tag)),
    );
    writeJournal(dir, { ...earlier, entries: [...earlier.entries, lastEntry] });
    return Promise.resolve({ status, stderr });
  };
  return { host, dir, runner, calls: () => count };
}

/** Each path under `dir` with its sha256 (`dir` for a directory), in name order. */
function tree(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .sort()
      .map((rel) => {
        const full = path.join(dir, rel);
        return [
          rel,
          statSync(full).isDirectory()
            ? 'dir'
            : createHash('sha256').update(readFileSync(full)).digest('hex'),
        ];
      }),
  );
}

/** `dbGenerate` on the scratch host's class, its output kept. */
async function dbGenerate(
  host: string,
  runner: Runner,
): Promise<{ status: number; errors: string }> {
  const errors: string[] = [];
  const status = await generate.dbGenerate({
    hostDir: host,
    classes: [CLASS],
    runDrizzleKit: runner,
    writeError: (text) => errors.push(text),
    writeOut: () => undefined,
  });
  return { status, errors: errors.join('\n') };
}

/** The real drizzle-kit, through the script's own runner, with stdin closed so no prompt waits. */
const realKit: Runner = (run) => generate.runDrizzleKit(run);

const SCHEMA_HEAD = "import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';\n";

describe('restore', () => {
  it.each([
    ['numeric', '`price`.`amount` has type `numeric`'],
    ['rebuild-add-column', '`users` is rebuilt and fills `x`'],
    ['renamed-index', '`mother` is rebuilt after `CREATE INDEX mother_n_idx`'],
    ['view-rebuild', 'the view `parent_named`'],
    ['cycle', '`a`, `b` reference each other'],
    ['non-pk-key', 'not its primary key'],
    ['dropped-references-rebuilt', '`mid` is dropped while a surviving table references it'],
  ])('a post-step refusal (%s) leaves the directory as it was and exits 1', async (name, line) => {
    const { host, dir, runner } = await caseHost(name);
    const before = tree(dir);
    const { status, errors } = await dbGenerate(host, runner);
    expect(status).toBe(1);
    expect(errors).toContain(line);
    expect(errors).toContain(`Nothing was written for ${CLASS}.`);
    expect(tree(dir)).toEqual(before);
  });

  it('a refused entry with no snapshot leaves the directory as it was and exits 1', async () => {
    const { host, dir, runner } = await caseHost('strict-rebuild');
    const before = tree(dir);
    const removing: Runner = async (run) => {
      const result = await runner(run);
      rmSync(path.join(dir, 'meta', '0001_snapshot.json'));
      return result;
    };
    const { status, errors } = await dbGenerate(host, removing);
    expect(status).toBe(1);
    expect(errors).toMatch(/its snapshot meta\/0001_snapshot\.json is missing/);
    expect(tree(dir)).toEqual(before);
  });

  it('a drizzle-kit run that exits 2 after writing leaves the directory as it was and exits 2', async () => {
    const { host, dir, runner } = await caseHost('strict-rebuild', '', 2);
    const before = tree(dir);
    expect((await dbGenerate(host, runner)).status).toBe(2);
    expect(tree(dir)).toEqual(before);
  });

  it.each([
    'Error: Interactive prompts require a TTY terminal (process.stdin.isTTY or process.stdout.isTTY is false).',
    'SyntaxError: Unexpected token \'<\', "<<<<<<< HE"... is not valid JSON',
    'Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath \'./x\' is not defined by "exports"',
  ])(
    'a drizzle-kit run that exits 0 after writing, printing %j, leaves the directory as it was and exits 1',
    async (line) => {
      const { host, dir, runner } = await caseHost(
        'strict-rebuild',
        `${line}\n    at x (y.js:1:1)\n`,
        0,
      );
      const before = tree(dir);
      const { status, errors } = await dbGenerate(host, runner);
      expect(status).toBe(1);
      expect(errors).toContain(`drizzle-kit failed for ${CLASS}`);
      expect(tree(dir)).toEqual(before);
    },
  );

  it('a drizzle-kit run whose stderr holds only a warning keeps its migration, marked, and exits 0', async () => {
    const { host, dir, runner } = await caseHost(
      'strict-rebuild',
      '(node:1) [DEP0999] DeprecationWarning: the FooError: option is deprecated\n',
      0,
    );
    const { status } = await dbGenerate(host, runner);
    expect(status).toBe(0);
    const tag = readJournal(dir).entries.at(-1)!.tag;
    const text = readFileSync(path.join(dir, `${tag}.sql`), 'utf8');
    expect(text.split('\n', 1)[0]).toBe(postStep.MARK);
    expect(text).toContain('CREATE TABLE `__new_example__item`');
    expect(text).toContain(') STRICT;');
  });

  it('the stderr rule matches the error shapes and misses the others', () => {
    for (const line of [
      'Error: x',
      'SyntaxError: x',
      'Error [ERR_X]: x',
      'TypeError [ERR_INVALID_ARG_TYPE]: x',
    ]) {
      expect(line).toMatch(generate.ERROR_LINE);
    }
    for (const line of [
      'Boom [Error]: x',
      'Boom: x',
      'Error',
      '[Error: x]',
      'DOMException [AbortError]: x',
      '(node:1) [DEP0999] DeprecationWarning: the FooError: option is deprecated',
    ]) {
      expect(line).not.toMatch(generate.ERROR_LINE);
    }
  });

  it(
    'after a refusal, the two runs its message names each generate and pass',
    { timeout: 120_000 },
    async () => {
      const { host, dir } = scratchHost();
      const schema = (columns: string) =>
        writeFileSync(
          path.join(host, 'schema.ts'),
          `${SCHEMA_HEAD}export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name').notNull(), ${columns} });\n`,
        );
      schema("y: text('y').notNull()");
      expect((await dbGenerate(host, realKit)).status).toBe(0);

      schema("y: text('y'), x: text('x')");
      const before = tree(dir);
      const refused = await dbGenerate(host, realKit);
      expect(refused.status).toBe(1);
      expect(refused.errors).toContain('`users` is rebuilt and fills `x`');
      expect(refused.errors).toContain('Split the change across two db:generate runs');
      expect(tree(dir)).toEqual(before);

      schema("y: text('y').notNull(), x: text('x')");
      expect(await dbGenerate(host, realKit)).toMatchObject({ status: 0 });
      schema("y: text('y'), x: text('x')");
      expect(await dbGenerate(host, realKit)).toMatchObject({ status: 0 });

      const entries = readJournal(dir).entries;
      expect(entries).toHaveLength(3);
      const [, add, rebuild] = entries.map((e) =>
        readFileSync(path.join(dir, `${e.tag}.sql`), 'utf8'),
      );
      expect(add).toContain('ALTER TABLE `users` ADD `x` text;');
      expect(rebuild).toContain(
        'INSERT INTO `__new_users`(`id`, `name`, `y`, `x`) SELECT `id`, `name`, `y`, `x` FROM `users`',
      );
    },
  );
});

describe('unnamed snapshot', () => {
  /** A class with two migrations from the real drizzle-kit, the second undone by deleting its `.sql` and entry. */
  async function undone(): Promise<{
    host: string;
    dir: string;
    schema: (columns: string) => void;
  }> {
    const { host, dir } = scratchHost();
    const schema = (columns: string) =>
      writeFileSync(
        path.join(host, 'schema.ts'),
        `${SCHEMA_HEAD}export const t = sqliteTable('t', { id: integer('id').primaryKey(), ${columns} });\n`,
      );
    schema("x: text('x')");
    expect((await dbGenerate(host, realKit)).status).toBe(0);
    schema("x: text('x'), y: text('y')");
    expect((await dbGenerate(host, realKit)).status).toBe(0);
    const journal = readJournal(dir);
    const last = journal.entries.pop()!;
    rmSync(path.join(dir, `${last.tag}.sql`));
    writeJournal(dir, journal);
    return { host, dir, schema };
  }

  /** A runner that counts its calls and passes them to the real drizzle-kit. */
  function counting(): { runner: Runner; calls: () => number } {
    let count = 0;
    return {
      runner: (run) => {
        count++;
        return realKit(run);
      },
      calls: () => count,
    };
  }

  it(
    'refuses before drizzle-kit runs, schema.ts unchanged and changed; the fix generates',
    { timeout: 120_000 },
    async () => {
      const { host, dir, schema } = await undone();
      const before = tree(dir);
      for (const columns of [
        "x: text('x'), y: text('y')",
        "x: text('x'), y: text('y'), z: text('z')",
      ]) {
        schema(columns);
        const { runner, calls } = counting();
        const { status, errors } = await dbGenerate(host, runner);
        expect(status).toBe(1);
        expect(calls()).toBe(0);
        expect(errors).toContain(
          `db:generate: \`drizzle/${CLASS}/meta/0001_snapshot.json\` belongs to no migration, and drizzle-kit diffs against it`,
        );
        expect(errors).toContain(
          `Nothing was written for ${CLASS}. Delete that snapshot or restore its migration`,
        );
        expect(tree(dir)).toEqual(before);
      }

      schema("x: text('x'), y: text('y')");
      rmSync(path.join(dir, 'meta', '0001_snapshot.json'));
      const { runner, calls } = counting();
      expect((await dbGenerate(host, runner)).status).toBe(0);
      expect(calls()).toBe(1);
      const entries = readJournal(dir).entries;
      expect(readFileSync(path.join(dir, `${entries.at(-1)!.tag}.sql`), 'utf8')).toContain(
        'ALTER TABLE `t` ADD `y` text;',
      );
    },
  );

  it('a conflicted class journal runs drizzle-kit once, then exits 1 with its SyntaxError and the directory unchanged', async () => {
    const { host, dir } = scratchHost();
    mkdirSync(path.join(dir, 'meta'), { recursive: true });
    writeFileSync(
      path.join(dir, 'meta', '_journal.json'),
      '<<<<<<< HEAD\n{"version":"7","dialect":"sqlite","entries":[]}\n=======\n{"version":"7","dialect":"sqlite","entries":[]}\n>>>>>>> branch\n',
    );
    const before = tree(dir);
    let count = 0;
    const syntaxError = 'SyntaxError: Unexpected token \'<\', "<<<<<<< HE"... is not valid JSON';
    const runner: Runner = () => {
      count++;
      return Promise.resolve({ status: 0, stderr: `${syntaxError}\n` });
    };
    const errors: string[] = [];
    const status = await generate.dbGenerate({
      hostDir: host,
      classes: [CLASS],
      runDrizzleKit: async (run) => {
        const result = await runner(run);
        errors.push(result.stderr);
        return result;
      },
      writeError: (text) => errors.push(text),
      writeOut: () => undefined,
    });
    expect(count).toBe(1);
    expect(status).toBe(1);
    expect(errors.join('\n')).toContain(syntaxError);
    expect(tree(dir)).toEqual(before);
  });
});
