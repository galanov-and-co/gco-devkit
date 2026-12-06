/**
 * The host's `db:check-base` (`scripts/check-migrations-base.mjs` in the durable-object layer) fails a PR that changes
 * what the base branch already holds in a class's migrations directory (Phase 28, 28.9).
 *
 * HOW. One temporary repository holds the host at `edge/workers/tenant/`, as a scaffold does. `main` has class `Room`
 * with two entries (`0000` and the deployed `0001`). Each case branches from `main` (or `main-hall`, which adds the
 * class `Hall` with an empty journal), changes the tree and commits; the PR's merge commit is then built as GitHub
 * builds its merge ref (the base tip first parent, the head second), fetched into a fresh clone at depth 2 and checked
 * out, and the template's script runs with Node from the host's directory, as the Lint job's working directory runs it.
 *
 * The migrations are hand-built in drizzle-kit 0.31.11's shapes (journal, chained snapshots, `.sql`, `migrations.js`):
 * the comparison reads bytes and journal entries only, so a `generate` here appends one entry as drizzle-kit does. The
 * same script against trees drizzle-kit wrote is the 28.9 evidence run.
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and scaffolds nothing, so the default config runs it on every PR. It
 * cannot live in the template tree: the generated Worker collects `**\/*.unit.test.ts` into the Workers pool.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const SCRIPT = path.join(
  DEVKIT_ROOT,
  'tools/create-gco-app/templates/components/worker/durable-object/scripts/check-migrations-base.mjs',
);
const HOST = 'edge/workers/tenant';
const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const FIX = 'restore drizzle/Room as the base has it, then run one db:generate';

/** The environment of every git and script run: no inherited git or GitHub state, no user or system git config. */
function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('GIT_') && !key.startsWith('GITHUB_')) env[key] = value;
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
    ...extra,
  };
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    env: cleanEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

let scratch: string;
/** The repository's host directory, where every tree edit happens. */
let host: string;
let repo: string;
let prNumber = 0;
/** A clock for journal `when` values that only moves forward. */
let clock = 1_760_000_000_000;

interface Entry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

const at = (...parts: string[]) => path.join(host, ...parts);
const journalPath = (cls: string) => at('drizzle', cls, 'meta', '_journal.json');
const readJournal = (cls: string) =>
  JSON.parse(readFileSync(journalPath(cls), 'utf8')) as { entries: Entry[] };
const writeJson = (file: string, value: unknown) =>
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

function writeMigrationsJs(cls: string, entries: Entry[]) {
  const imports = entries
    .map((e) => `import m${e.tag.slice(0, 4)} from './${e.tag}.sql';\n`)
    .join('');
  const keys = entries.map((e) => `      m${e.tag.slice(0, 4)}`).join(',\n');
  writeFileSync(
    at('drizzle', cls, 'migrations.js'),
    `import journal from './meta/_journal.json';\n${imports}\n  export default {\n    journal,\n    migrations: {\n${keys}\n    }\n  }\n  `,
  );
}

/** The class's directory as `add durable-object --class` renders it: config, empty journal, no migration. */
function emptyClass(cls: string) {
  mkdirSync(at('drizzle', cls, 'meta'), { recursive: true });
  writeFileSync(
    at('drizzle', `${cls}.config.ts`),
    `import { defineConfig } from 'drizzle-kit';\nexport default defineConfig({ dialect: 'sqlite', driver: 'durable-sqlite', schema: ['./src/example/schema.ts'], out: './drizzle/${cls}' });\nexport const withoutRowid: string[] = [];\n`,
  );
  writeFileSync(at('drizzle', cls, 'migrations.d.ts'), '// the template file\n');
  writeJson(journalPath(cls), { version: '7', dialect: 'sqlite', entries: [] });
  writeMigrationsJs(cls, []);
}

/** One `db:generate` for the class, in drizzle-kit's shapes: a `.sql`, a snapshot chained to the last and an entry. */
function generate(cls: string, words: string) {
  const journal = readJournal(cls);
  const idx = journal.entries.length;
  const n = String(idx).padStart(4, '0');
  const tag = `${n}_${words}`;
  const prevId =
    idx === 0
      ? ZERO_ID
      : (
          JSON.parse(
            readFileSync(
              at('drizzle', cls, 'meta', `${String(idx - 1).padStart(4, '0')}_snapshot.json`),
              'utf8',
            ),
          ) as {
            id: string;
          }
        ).id;
  clock += 60_000;
  writeFileSync(
    at('drizzle', cls, `${tag}.sql`),
    `CREATE TABLE \`${words}\` (\n\t\`id\` text PRIMARY KEY NOT NULL\n);\n`,
  );
  writeJson(at('drizzle', cls, 'meta', `${n}_snapshot.json`), {
    version: '6',
    dialect: 'sqlite',
    id: randomUUID(),
    prevId,
    tables: { [words]: { name: words, columns: {} } },
  });
  journal.entries.push({ idx, version: '6', when: clock, tag, breakpoints: true });
  writeJson(journalPath(cls), journal);
  writeMigrationsJs(cls, journal.entries);
}

function listed(...classes: string[]) {
  writeFileSync(
    at('src', 'worker.generated.ts'),
    `// generated by create-gco-app add — never hand-edit\nexport const bindings = [] as const;\nexport const classes = [${classes.map((c) => `'${c}'`).join(', ')}] as const;\n`,
  );
}

function commit(message: string) {
  git(host, 'add', '--all', '.');
  git(host, 'commit', '-q', '--allow-empty', '-m', message);
}

/** `git mv` the class's directory and config, and list the new name in the old one's place. */
function rename(from: string, to: string) {
  git(host, 'mv', `drizzle/${from}`, `drizzle/${to}`);
  git(host, 'mv', `drizzle/${from}.config.ts`, `drizzle/${to}.config.ts`);
  const generated = readFileSync(at('src', 'worker.generated.ts'), 'utf8');
  writeFileSync(at('src', 'worker.generated.ts'), generated.replace(`'${from}'`, `'${to}'`));
}

/** The fix every failure names: the class's directory as the base has it (under `to` when renamed), then one generate. */
function restoreAndGenerate(base: string, { from = 'Room', to = 'Room' } = {}) {
  git(host, 'rm', '-rqf', '--ignore-unmatch', `drizzle/${to}`);
  if (existsSync(at('drizzle', to))) rmSync(at('drizzle', to), { recursive: true });
  git(host, 'checkout', base, '--', `drizzle/${from}`);
  if (from !== to) git(host, 'mv', `drizzle/${from}`, `drizzle/${to}`);
  generate(to, 'after_fix');
}

interface Pr {
  /** The fresh clone's host directory, the merge commit checked out. */
  ci: string;
  head: string;
  base: string;
}

/**
 * Branch from `base`, apply `change`, commit; build the merge commit as GitHub builds a PR's merge ref and fetch it
 * into a fresh clone at `depth`.
 */
function openPr(change: () => void, { base = 'main', depth = 2 } = {}): Pr {
  prNumber += 1;
  // A case that failed partway leaves its edits behind; the next one starts from a clean tree.
  git(repo, 'reset', '-q', '--hard');
  git(repo, 'clean', '-fdq');
  git(host, 'checkout', '-q', '-B', `pr-${prNumber}`, base);
  change();
  commit(`pr ${prNumber}`);
  const head = git(host, 'rev-parse', 'HEAD').trim();
  git(host, 'checkout', '-q', '--detach', base);
  git(host, 'merge', '-q', '--no-ff', '--no-edit', head);
  git(host, 'update-ref', `refs/pull/${prNumber}/merge`, 'HEAD');
  git(host, 'checkout', '-q', 'main');
  const clone = path.join(scratch, `ci-${prNumber}-${depth}`);
  mkdirSync(clone);
  git(clone, 'init', '-q');
  git(
    clone,
    'fetch',
    '-q',
    `--depth=${depth}`,
    `file://${repo}`,
    `+refs/pull/${prNumber}/merge:refs/remotes/pull/${prNumber}/merge`,
  );
  git(clone, 'checkout', '-q', '--detach', `refs/remotes/pull/${prNumber}/merge`);
  return { ci: path.join(clone, HOST), head, base: git(host, 'rev-parse', base).trim() };
}

function check(
  pr: Pr,
  env: Record<string, string> = { GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_SHA: pr.head },
) {
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: pr.ci,
    env: cleanEnv(env),
    encoding: 'utf8',
  });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

function expectFails(pr: Pr, ...parts: string[]) {
  const { code, out } = check(pr);
  for (const part of parts) expect(out).toContain(part);
  expect(code, out).toBe(1);
}

function expectPasses(pr: Pr, printed: string) {
  const { code, out } = check(pr);
  expect(out).toContain(`passes: compared ${printed}`);
  expect(code, out).toBe(0);
}

beforeAll(() => {
  scratch = mkdtempSync(path.join(tmpdir(), 'gco-check-migrations-base-'));
  repo = path.join(scratch, 'repo');
  host = path.join(repo, HOST);
  mkdirSync(path.join(host, 'src'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(at('package.json'), '{ "name": "@worker/tenant", "type": "module" }\n');
  listed('Room');
  emptyClass('Room');
  generate('Room', 'create_item');
  commit('base: Room 0000');
  // A branch generated from the base before main's 0001: the rebase cases take its side.
  git(host, 'checkout', '-q', '-b', 'early');
  generate('Room', 'early_column');
  commit('early: 0001 from the base');
  git(host, 'checkout', '-q', 'main');
  generate('Room', 'deployed_column');
  commit('main: 0001 (deployed)');
  git(host, 'checkout', '-q', '-b', 'main-hall');
  emptyClass('Hall');
  listed('Room', 'Hall');
  commit('main-hall: Hall, empty journal');
  git(host, 'checkout', '-q', 'main');
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** A rebase onto main whose conflicted journal, snapshot and `migrations.js` were resolved to the branch's side. */
function branchSideRebase() {
  git(
    host,
    'checkout',
    'early',
    '--',
    'drizzle/Room/0001_early_column.sql',
    'drizzle/Room/migrations.js',
  );
  git(
    host,
    'checkout',
    'early',
    '--',
    'drizzle/Room/meta/_journal.json',
    'drizzle/Room/meta/0001_snapshot.json',
  );
}

const deployedSql = () => at('drizzle', 'Room', '0001_deployed_column.sql');

describe('db:check-base: a change to what the base holds fails, naming the file and the fix', () => {
  it('the branch-side rebase', () => {
    expectFails(
      openPr(branchSideRebase),
      'drizzle/Room/meta/0001_snapshot.json: changed from the base',
      FIX,
    );
  });

  it("that rebase with main's .sql deleted", () => {
    const pr = openPr(() => {
      branchSideRebase();
      git(host, 'rm', '-q', 'drizzle/Room/0001_deployed_column.sql');
    });
    expectFails(pr, 'drizzle/Room/0001_deployed_column.sql: deleted from the base', FIX);
  });

  it('an edited deployed .sql', () => {
    const pr = openPr(() =>
      writeFileSync(deployedSql(), `${readFileSync(deployedSql(), 'utf8')}-- edited\n`),
    );
    expectFails(pr, 'drizzle/Room/0001_deployed_column.sql: changed from the base', FIX);
  });

  it('a deleted deployed .sql', () => {
    const pr = openPr(() => git(host, 'rm', '-q', 'drizzle/Room/0001_deployed_column.sql'));
    expectFails(pr, 'drizzle/Room/0001_deployed_column.sql: deleted from the base', FIX);
  });

  it('a raised deployed `when`', () => {
    const pr = openPr(() => {
      const journal = readJournal('Room');
      journal.entries[1]!.when += 1;
      writeJson(journalPath('Room'), journal);
    });
    expectFails(
      pr,
      "drizzle/Room/meta/_journal.json: the base's entry 0001_deployed_column is changed",
      FIX,
    );
  });

  it.each([
    ['the branch-side rebase', branchSideRebase],
    ['an edited deployed .sql', () => writeFileSync(deployedSql(), '-- edited\n')],
    [
      'a deleted deployed .sql',
      () => git(host, 'rm', '-q', 'drizzle/Room/0001_deployed_column.sql'),
    ],
  ])('%s, fixed as the message says, passes', (_name, change) => {
    expectPasses(
      openPr(() => {
        change();
        restoreAndGenerate('main');
      }),
      'Room',
    );
  });
});

describe('db:check-base: a renamed class is compared under its new name', () => {
  it('renamed with `git mv` passes, naming both', () => {
    expectPasses(
      openPr(() => rename('Room', 'Chat')),
      'Room as Chat',
    );
  });

  it('renamed, then one db:generate, passes', () => {
    expectPasses(
      openPr(() => {
        rename('Room', 'Chat');
        generate('Chat', 'after_rename');
      }),
      'Room as Chat',
    );
  });

  it('a rename that loses a deployed entry fails', () => {
    const pr = openPr(() => {
      rename('Room', 'Chat');
      git(
        host,
        'rm',
        '-qf',
        'drizzle/Chat/0001_deployed_column.sql',
        'drizzle/Chat/meta/0001_snapshot.json',
      );
      const journal = JSON.parse(readFileSync(journalPath('Chat'), 'utf8')) as { entries: Entry[] };
      journal.entries.pop();
      writeJson(journalPath('Chat'), journal);
      writeMigrationsJs('Chat', journal.entries);
    });
    expectFails(
      pr,
      "drizzle/Chat/0001_deployed_column.sql (the base's drizzle/Room, compared as its rename): deleted from the base",
      'restore drizzle/Room as the base has it under drizzle/Chat, then run one db:generate',
    );
  });

  it('a rename that edits a deployed .sql fails', () => {
    const pr = openPr(() => {
      rename('Room', 'Chat');
      writeFileSync(at('drizzle', 'Chat', '0000_create_item.sql'), '-- edited\n');
    });
    expectFails(
      pr,
      "drizzle/Chat/0000_create_item.sql (the base's drizzle/Room, compared as its rename): changed",
    );
  });

  it('a rename that loses a deployed entry, fixed as the message says, passes', () => {
    const pr = openPr(() => {
      rename('Room', 'Chat');
      git(host, 'rm', '-qf', 'drizzle/Chat/0001_deployed_column.sql');
      restoreAndGenerate('main', { from: 'Room', to: 'Chat' });
    });
    expectPasses(pr, 'Room as Chat');
  });

  it('a rename beside a new class fails, naming the three directories', () => {
    const pr = openPr(() => {
      rename('Room', 'Chat');
      emptyClass('Lobby');
      listed('Chat', 'Lobby');
    });
    expectFails(pr, 'drizzle/Room removed while drizzle/Chat, drizzle/Lobby added');
  });

  it('a deleted class beside a new one fails with both readings', () => {
    const pr = openPr(() => {
      git(host, 'rm', '-rq', 'drizzle/Room', 'drizzle/Room.config.ts');
      emptyClass('Lobby');
      generate('Lobby', 'create_lobby');
      listed('Lobby');
    });
    expectFails(
      pr,
      'drizzle/Room removed and drizzle/Lobby added share no migration',
      'restore drizzle/Room as the base has it and git mv it to drizzle/Lobby, then run one db:generate',
      'ship them in separate PRs',
    );
  });

  it('a deleted class with an empty journal beside a new one passes as a rename', () => {
    const pr = openPr(
      () => {
        git(host, 'rm', '-rq', 'drizzle/Hall', 'drizzle/Hall.config.ts');
        emptyClass('Den');
        generate('Den', 'create_den');
        listed('Room', 'Den');
      },
      { base: 'main-hall' },
    );
    expectPasses(pr, 'Room, Hall as Den (Hall had no migration)');
  });

  it('a class with an empty journal renamed passes', () => {
    expectPasses(
      openPr(() => rename('Hall', 'Den'), { base: 'main-hall' }),
      'Room, Hall as Den (Hall had no migration)',
    );
  });

  it('two class directories removed while one is added fails, naming them', () => {
    const pr = openPr(
      () => {
        git(host, 'rm', '-rq', 'drizzle/Hall', 'drizzle/Room');
        emptyClass('Den');
        listed('Den');
      },
      { base: 'main-hall' },
    );
    expectFails(pr, 'drizzle/Hall, drizzle/Room removed while drizzle/Den added');
  });
});

describe('db:check-base: what it compared', () => {
  it('a plain PR passes, naming the class it compared', () => {
    expectPasses(
      openPr(() => generate('Room', 'plain_column')),
      'Room',
    );
  });

  it("a PR that edits the class's config passes", () => {
    const pr = openPr(() =>
      writeFileSync(
        at('drizzle', 'Room.config.ts'),
        `${readFileSync(at('drizzle', 'Room.config.ts'), 'utf8')}// edited\n`,
      ),
    );
    expectPasses(pr, 'Room');
  });

  it('a PR that edits migrations.d.ts passes', () => {
    expectPasses(
      openPr(() =>
        writeFileSync(at('drizzle', 'Room', 'migrations.d.ts'), '// a later template revision\n'),
      ),
      'Room',
    );
  });

  it('a PR that adds a class passes', () => {
    const pr = openPr(() => {
      emptyClass('Lobby');
      listed('Room', 'Lobby');
    });
    expectPasses(pr, 'Room');
  });

  it('a PR that deletes a class passes, the class named as not compared', () => {
    const pr = openPr(() => {
      git(host, 'rm', '-rq', 'drizzle/Room', 'drizzle/Room.config.ts');
      listed();
    });
    const { code, out } = check(pr);
    expect(out).toContain('passes: compared none; not compared (deleted): Room');
    expect(code, out).toBe(0);
  });

  it('a class directory removed while the generated file still lists the class fails', () => {
    const pr = openPr(() => git(host, 'rm', '-rq', 'drizzle/Room'));
    expectFails(
      pr,
      'Room: src/worker.generated.ts lists it and the base has drizzle/Room, but it was not compared',
    );
  });

  it('that removed directory, restored, passes', () => {
    const pr = openPr(() => {
      git(host, 'rm', '-rq', 'drizzle/Room');
      git(host, 'checkout', 'main', '--', 'drizzle/Room');
    });
    expectPasses(pr, 'Room');
  });
});

describe('db:check-base: the merge commit and the event', () => {
  it('a merge commit fetched at depth 1 fails', () => {
    const pr = openPr(() => generate('Room', 'shallow_column'), { depth: 1 });
    expectFails(
      pr,
      "HEAD has no second parent: check out the pull request's merge commit at fetch-depth 2",
    );
  });

  it('a merge commit whose second parent is not the head fails', () => {
    const pr = openPr(() => generate('Room', 'stale_column'));
    const { code, out } = check(pr, {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_HEAD_SHA: pr.base,
    });
    expect(out).toContain(`not the PR head ${pr.base}: push again`);
    expect(code, out).toBe(1);
  });

  it('a pull_request run with no GITHUB_HEAD_SHA fails', () => {
    const pr = openPr(() => generate('Room', 'unset_column'));
    const { code, out } = check(pr, { GITHUB_EVENT_NAME: 'pull_request' });
    expect(out).toContain('GITHUB_HEAD_SHA is not set');
    expect(code, out).toBe(1);
  });

  it.each(['push', 'workflow_dispatch'])(
    'on `%s` nothing is compared, even a changed deployed .sql',
    (event) => {
      const pr = openPr(() => writeFileSync(deployedSql(), '-- edited\n'));
      const { code, out } = check(pr, { GITHUB_EVENT_NAME: event });
      expect(out).toContain(`${event} is not a pull request: nothing compared`);
      expect(code, out).toBe(0);
    },
  );
});
