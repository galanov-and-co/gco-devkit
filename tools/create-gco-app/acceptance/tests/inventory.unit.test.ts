/**
 * The acceptance parity guard's records: the inventory diff, the scaffold
 * list's stability, and the run ledger's union check.
 *
 * The CI job `acceptance-parity` runs the real check against the committed
 * files; these tests pin the pieces that check rests on, so a check that would
 * pass whatever the suite did goes red here first.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  ACCEPTANCE_LIST_ENV,
  acceptanceTests,
  applyRenames,
  collect,
  diffLines,
  INVENTORY_PATH,
  type Inventory,
  listTests,
  mappedDiff,
  mappedVerdict,
  parseCheckArgs,
  recordLines,
  renameProblems,
  type Renames,
  ROWS_SECTION,
  VITEST_CONFIGS,
  withCommittedRenames,
} from '../../scripts/acceptance-inventory.js';
import { RELEASE_BRANCH } from '../../scripts/release-gate.mjs';
import { runGoModTidy } from '../../src/scaffold/go-mod-tidy.js';
import { INSTALL_MODE_VARIABLE } from '../harness/cli-e2e-install-mode.js';
import { SCAFFOLD_LIST_PATH } from '../selection.js';
import { generateViaCreate } from '../harness/generate.js';
import { ledgerProblems, type Ledger, type LedgerEntry } from '../harness/ledger.js';
import { generatedFileHashes, scaffoldEntryLine } from '../harness/structural.js';
import { cleanupAll, cleanupDir } from '../harness/workspace.js';
import { getScenario } from '../scenarios.js';

// `go mod tidy` reaches the host's Go toolchain and the module proxy; here it
// only records that it was called.
vi.mock('../../src/scaffold/go-mod-tidy.js', () => ({ runGoModTidy: vi.fn() }));

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SCAFFOLD_LIST_FILE = path.join(PACKAGE_ROOT, '..', '..', SCAFFOLD_LIST_PATH);

// `generatedFileHashes` removes each scenario, but not the suite root they share (gco-devkit#536).
afterAll(cleanupAll);

function committedInventory(): Inventory {
  return JSON.parse(readFileSync(INVENTORY_PATH, 'utf8')) as Inventory;
}

function withDefaultTests(inventory: Inventory, tests: readonly string[]): Inventory {
  return { ...inventory, tests: { ...inventory.tests, default: tests } };
}

describe('the inventory', () => {
  it('reads every vitest config in the package, the contract config included', () => {
    const onDisk = readdirSync(PACKAGE_ROOT)
      .filter((name) => /^vitest(\..+)?\.config\.(c|m)?(t|j)s$/.test(name))
      .sort();
    expect(Object.values(VITEST_CONFIGS).sort()).toEqual(onDisk);
    const inventory = committedInventory();
    for (const section of Object.keys(VITEST_CONFIGS) as (keyof typeof VITEST_CONFIGS)[]) {
      expect(inventory.tests[section].length, `tests.${section} is empty`).toBeGreaterThan(0);
    }
  });

  it(
    'lists a test the host gates off, under the same ID on every host',
    async () => {
      const config = path.join('acceptance', 'inventory', 'fixtures', 'gated.config.ts');
      const file = path.join('acceptance', 'inventory', 'fixtures', 'gated.fixture.ts');
      expect(await listTests(config)).toEqual([
        `${file} > a gated block > is inside it`,
        `${file} > is gated off (<gate>)`,
        `${file} > runs`,
      ]);
    },
    60_000,
  );

  it.each<Record<string, string>>([
    { GITHUB_HEAD_REF: RELEASE_BRANCH },
    { [INSTALL_MODE_VARIABLE]: 'registry' },
  ])(
    "lists cli.e2e's linked install proof under %o, as on every other PR",
    async (env) => {
      onTestFinished(() => {
        vi.unstubAllEnvs();
      });
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
      const config = path.join('acceptance', 'inventory', 'fixtures', 'install-mode.config.ts');
      const file = path.join('acceptance', 'inventory', 'fixtures', 'install-mode.fixture.ts');
      expect(await listTests(config)).toEqual([`${file} > installs (linked)`]);
    },
    60_000,
  );

  it('shows a deleted test as one removed line', () => {
    const committed = committedInventory();
    const [deleted, ...kept] = committed.tests.default;
    const diff = diffLines(
      recordLines(committed),
      recordLines(withDefaultTests(committed, kept)),
    );
    expect(diff).toEqual([`- tests.default: ${deleted}`]);
  });

  it('shows a renamed test as a removed and an added line', () => {
    const committed = committedInventory();
    const [old, ...rest] = committed.tests.default;
    const renamed = `${old} (renamed)`;
    const diff = diffLines(
      recordLines(committed),
      recordLines(withDefaultTests(committed, [renamed, ...rest])),
    );
    expect(diff).toEqual([`- tests.default: ${old}`, `+ tests.default: ${renamed}`]);
  });

  it('counts a test ID listed twice as its own line', () => {
    expect(diffLines(['a: x'], ['a: x', 'a: x'])).toEqual(['+ a: x']);
  });

  it('matches the committed inventory line for line when nothing changed', () => {
    const lines = recordLines(committedInventory());
    expect(diffLines(lines, [...lines].reverse())).toEqual([]);
  });
});

describe('the acceptance listing collect keeps (gco-devkit#1340)', () => {
  const dir = mkdtemp(path.join(tmpdir(), 'cga-inventory-listing-'));
  afterAll(async () => {
    await rm(await dir, { recursive: true, force: true });
  });
  const pkg = path.resolve(import.meta.dirname, '..', '..');
  const listed = [
    { name: 'b test', file: path.join(pkg, 'acceptance', 'tests', 'b.test.ts'), projectName: 'acceptance' },
    { name: 'a test', file: path.join(pkg, 'acceptance', 'tests', 'a.test.ts'), projectName: 'acceptance' },
  ];

  it('reads the kept listing and lists nothing again', async () => {
    const file = path.join(await dir, 'listing.json');
    await writeFile(file, JSON.stringify(listed));
    const list = vi.fn(() => Promise.resolve(['never used']));
    expect(await acceptanceTests(file, list)).toEqual([
      'acceptance|acceptance/tests/a.test.ts > a test',
      'acceptance|acceptance/tests/b.test.ts > b test',
    ]);
    expect(list).not.toHaveBeenCalled();
  });

  it('lists the suite itself, under the env collect uses, when no listing is given', async () => {
    const list = vi.fn(() => Promise.resolve(['listed now']));
    expect(await acceptanceTests(undefined, list)).toEqual(['listed now']);
    expect(list).toHaveBeenCalledExactlyOnceWith(VITEST_CONFIGS.acceptance, ACCEPTANCE_LIST_ENV);
    expect(ACCEPTANCE_LIST_ENV).toEqual({
      GCO_SKIP_SHARED_SCAFFOLDS: '1',
      GCO_ACCEPTANCE_LANE: '',
      GCO_ACCEPTANCE_PROBE_ONCE: '1',
    });
  });

  it('fails on a missing listing rather than listing the suite again', async () => {
    const file = path.join(await dir, 'absent.json');
    const list = vi.fn(() => Promise.resolve(['listed now']));
    await expect(acceptanceTests(file, list)).rejects.toThrow(`${file}: no acceptance listing`);
    expect(list).not.toHaveBeenCalled();
  });

  it('collect fails on a collection error and leaves no listing, an old one included', async () => {
    const file = path.join(await dir, 'stale.json');
    await writeFile(file, JSON.stringify(listed));
    const write = vi.fn(() => Promise.reject(new Error('collection error')));
    await expect(collect(file, write)).rejects.toThrow('collection error');
    expect(write).toHaveBeenCalledExactlyOnceWith(VITEST_CONFIGS.acceptance, ACCEPTANCE_LIST_ENV, file);
    await expect(readFile(file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('collect keeps the listing it wrote, for the check to read', async () => {
    const file = path.join(await dir, 'kept.json');
    const write = vi.fn((_config: string, _env: NodeJS.ProcessEnv, out: string) => writeFile(out, JSON.stringify(listed)));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      expect(await collect(file, write)).toBe(0);
    } finally {
      log.mockRestore();
    }
    expect(await acceptanceTests(file)).toHaveLength(2);
  });

  it('takes --base and --acceptance-listing in either order, each once', () => {
    expect(parseCheckArgs([])).toEqual({});
    expect(parseCheckArgs(['--base', 'main'])).toEqual({ base: 'main' });
    expect(parseCheckArgs(['--acceptance-listing', 'l.json', '--base', 'main'])).toEqual({
      base: 'main',
      listing: 'l.json',
    });
    expect(parseCheckArgs(['--base'])).toBeUndefined();
    expect(parseCheckArgs(['--base', '--acceptance-listing'])).toBeUndefined();
    expect(parseCheckArgs(['--base', 'a', '--base', 'b'])).toBeUndefined();
    expect(parseCheckArgs(['--other', 'x'])).toBeUndefined();
  });
});

describe('the mapped check', () => {
  // A base inventory written under old names, and the same suite read under new ones.
  const base = {
    tests: {
      default: ['scaffolder|acceptance/harness/old.unit.test.ts > old > keeps'],
      contract: [],
      acceptance: ['acceptance/tests/old-a.acceptance.test.ts > A [old] > runs'],
    },
    oldRows: ['website/build:one laterInstances=true', 'worker/lint:one laterInstances=false'],
    requiredCiSteps: ['make:quality:server/server'],
    scenarios: ['root-only'],
  };
  const renames: Renames = {
    sections: { oldRows: ROWS_SECTION },
    tests: {
      'scaffolder|acceptance/harness/old.unit.test.ts > old > keeps':
        'scaffolder|acceptance/harness/new.unit.test.ts > new > keeps',
      'acceptance/tests/old-a.acceptance.test.ts > A [old] > runs':
        'acceptance/tests/new-a.acceptance.test.ts > A [new] > runs',
    },
    rows: { 'website/build:one': 'website/build:uno', 'worker/lint:one': 'worker/lint:uno' },
  };
  const fresh = {
    tests: {
      default: ['scaffolder|acceptance/harness/new.unit.test.ts > new > keeps'],
      contract: [],
      acceptance: ['acceptance/tests/new-a.acceptance.test.ts > A [new] > runs'],
    },
    [ROWS_SECTION]: ['website/build:uno laterInstances=true', 'worker/lint:uno laterInstances=false'],
    requiredCiSteps: ['make:quality:server/server'],
    scenarios: ['root-only'],
  };

  function without<T extends Record<string, string>>(map: T, key: string): Record<string, string> {
    return Object.fromEntries(Object.entries(map).filter(([k]) => k !== key));
  }

  it('lists nothing when every old test ID and row key maps to the one the suite now holds', () => {
    expect(mappedDiff(applyRenames(base, renames), fresh)).toEqual([]);
  });

  it('lists an old test ID the map leaves out as removed, and its new ID as added', () => {
    const old = 'acceptance/tests/old-a.acceptance.test.ts > A [old] > runs';
    const partial = { ...renames, tests: without(renames.tests ?? {}, old) };
    expect(mappedDiff(applyRenames(base, partial), fresh)).toEqual([
      '+ tests.acceptance: acceptance/tests/new-a.acceptance.test.ts > A [new] > runs',
      `- tests.acceptance: ${old}`,
    ]);
  });

  it('lists an old row key the map leaves out as removed, and its new key as added', () => {
    const partial = { ...renames, rows: without(renames.rows ?? {}, 'worker/lint:one') };
    expect(mappedDiff(applyRenames(base, partial), fresh)).toEqual([
      `- ${ROWS_SECTION}: worker/lint:one`,
      `+ ${ROWS_SECTION}: worker/lint:uno`,
    ]);
  });

  it('lists a changed later-instance flag as a changed row, not a removed and an added one', () => {
    const flipped = {
      ...fresh,
      [ROWS_SECTION]: ['website/build:uno laterInstances=false', 'worker/lint:uno laterInstances=false'],
    };
    expect(mappedDiff(applyRenames(base, renames), flipped)).toEqual([
      `~ ${ROWS_SECTION}: website/build:uno laterInstances true -> false`,
    ]);
  });

  it('lists a row newly marked localized as a changed row, not a removed and an added one', () => {
    const marked = {
      ...fresh,
      [ROWS_SECTION]: ['website/build:uno laterInstances=true', 'worker/lint:uno laterInstances=false localized=true'],
    };
    expect(mappedDiff(applyRenames(base, renames), marked)).toEqual([
      `~ ${ROWS_SECTION}: worker/lint:uno laterInstances false -> false localized=true`,
    ]);
  });

  it('lists a test the suite no longer holds, whatever the map says', () => {
    const lost = { ...fresh, tests: { ...fresh.tests, default: [] } };
    expect(mappedDiff(applyRenames(base, renames), lost)).toEqual([
      '- tests.default: scaffolder|acceptance/harness/new.unit.test.ts > new > keeps',
    ]);
  });

  it('lists an added test, row, CI step or scenario, and a removed scenario', () => {
    const added = 'scaffolder|acceptance/harness/new.unit.test.ts > new > adds';
    const grown = {
      ...fresh,
      tests: { ...fresh.tests, default: [...fresh.tests.default, added] },
      [ROWS_SECTION]: [...fresh[ROWS_SECTION], 'go/lint:negative laterInstances=true'],
      requiredCiSteps: [...fresh.requiredCiSteps, 'make:quality:go/go'],
      scenarios: ['website-only'],
    };
    expect(mappedDiff(applyRenames(base, renames), grown).sort()).toEqual(
      [
        `+ tests.default: ${added}`,
        `+ ${ROWS_SECTION}: go/lint:negative`,
        '+ requiredCiSteps: make:quality:go/go',
        '+ scenarios: website-only',
        '- scenarios: root-only',
      ].sort(),
    );
  });

  it('fails a PR that changes the map when it lists a line', () => {
    const lost = { ...fresh, tests: { ...fresh.tests, default: [] } };
    expect(mappedVerdict(base, renames, lost)).toEqual({
      lines: ['- tests.default: scaffolder|acceptance/harness/new.unit.test.ts > new > keeps'],
      renaming: true,
      exit: 1,
    });
  });

  it('reports, and passes, the lines of a PR that leaves the map as the base holds it', () => {
    const lost = { ...fresh, tests: { ...fresh.tests, default: [] } };
    expect(mappedVerdict({ ...fresh, renames }, renames, lost)).toEqual({
      lines: ['- tests.default: scaffolder|acceptance/harness/new.unit.test.ts > new > keeps'],
      renaming: false,
      exit: 0,
    });
  });

  it('passes a PR that changes the map when it lists no line', () => {
    expect(mappedVerdict(base, renames, fresh)).toEqual({ lines: [], renaming: true, exit: 0 });
  });

  it('keeps the committed map when the inventory is rewritten', () => {
    const suite = fresh as unknown as Inventory;
    expect(withCommittedRenames(suite, { renames })).toEqual({ ...fresh, renames });
    expect(withCommittedRenames(suite, {})).toEqual(fresh);
  });

  it('accepts a map that names each old ID once and each new one once', () => {
    expect(renameProblems(renames, fresh)).toEqual([]);
  });

  it('refuses two old IDs mapped to one new one, an ID mapped to itself, and an old ID the suite still holds', () => {
    const bad: Renames = {
      tests: {
        'a > x': 'b > x',
        'c > x': 'b > x',
        'd > x': 'd > x',
        'scaffolder|acceptance/harness/new.unit.test.ts > new > keeps': 'e > x',
      },
      rows: { 'website/build:uno': 'website/build:dos' },
    };
    expect(renameProblems(bad, fresh)).toEqual([
      'renames.tests: a > x and c > x both map to b > x',
      'renames.tests: d > x maps to itself',
      'renames.tests: scaffolder|acceptance/harness/new.unit.test.ts > new > keeps is an old ID the suite still holds',
      `renames.rows: website/build:uno is an old key the suite still holds`,
    ]);
  });

  it('keeps the committed map one-to-one against the committed inventory', () => {
    const committed = committedInventory();
    expect(renameProblems(committed.renames ?? {}, committed)).toEqual([]);
  });
});

describe('the scaffold list', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // One scenario, not all 13: `full-multi-stack` renders every component type,
  // database kind and second instance the generator has, so a date reaching
  // any template reaches it, and one scenario costs a thirteenth of the time in
  // the default suite.
  async function generateAt(now: Date): Promise<readonly string[]> {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    try {
      return await generatedFileHashes(getScenario('full-multi-stack'));
    } finally {
      vi.useRealTimers();
    }
  }

  it(
    'is the same with the clock moved a day',
    async () => {
      const today = await generateAt(new Date('2026-11-14T12:00:00Z'));
      const tomorrow = await generateAt(new Date('2026-11-15T12:00:00Z'));
      expect(today.length).toBeGreaterThan(1000);
      expect(diffLines(today, tomorrow)).toEqual([]);
    },
    // Two full-multi-stack scaffolds, which a loaded CI runner stretches. In 43 create-gco-app-2 shard jobs
    // 2026-12-06..08 the 42 that passed took at most 113.9 s, and one timed out at the 120 s budget it had then.
    // Budget: 2 x that 120 s timeout, rounded up to the next 5 s.
    240_000,
  );

  it('runs no go mod tidy, which a scaffold made for a project does', async () => {
    const go = getScenario('go-only');
    vi.mocked(runGoModTidy).mockClear();
    const lines = await generatedFileHashes(go);
    expect(lines.some((line) => line.startsWith('server/api/go.mod '))).toBe(true);
    expect(runGoModTidy).not.toHaveBeenCalled();

    const scaffold = await generateViaCreate(go, { linkLocalDeps: false });
    try {
      expect(runGoModTidy).toHaveBeenCalledWith(path.join(scaffold.projectDir, 'server', 'api'));
    } finally {
      await cleanupDir(scaffold.scenarioDir);
    }
  });

  it('records the exec bit and a symlink, as git does', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cga-scaffold-line-'));
    try {
      await writeFile(path.join(dir, 'AGENTS.md'), 'x\n');
      await writeFile(path.join(dir, 'healthcheck'), 'x\n');
      await symlink('AGENTS.md', path.join(dir, 'CLAUDE.md'));
      const sha = (await scaffoldEntryLine(dir, 'AGENTS.md')).split(' ')[2];
      expect(sha).toMatch(/^[0-9a-f]{64}$/);

      await chmod(path.join(dir, 'AGENTS.md'), 0o664);
      await chmod(path.join(dir, 'healthcheck'), 0o755);
      expect(await scaffoldEntryLine(dir, 'AGENTS.md')).toBe(`AGENTS.md 100644 ${sha}`);
      expect(await scaffoldEntryLine(dir, 'healthcheck')).toBe(`healthcheck 100755 ${sha}`);
      expect(await scaffoldEntryLine(dir, 'CLAUDE.md')).toBe('CLAUDE.md 120000 -> AGENTS.md');

      // A dropped exec bit is a line; a group bit a umask sets is not.
      await chmod(path.join(dir, 'healthcheck'), 0o644);
      expect(await scaffoldEntryLine(dir, 'healthcheck')).toBe(`healthcheck 100644 ${sha}`);
      await chmod(path.join(dir, 'AGENTS.md'), 0o600);
      expect(await scaffoldEntryLine(dir, 'AGENTS.md')).toBe(`AGENTS.md 100644 ${sha}`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lists the symlink and executables full-multi-stack generates', () => {
    const list = JSON.parse(readFileSync(SCAFFOLD_LIST_FILE, 'utf8')) as Record<string, string[]>;
    const lines = list['full-multi-stack'] ?? [];
    expect(lines).toContain('CLAUDE.md 120000 -> AGENTS.md');
    expect(lines.filter((line) => line.includes(' 100755 ')).length).toBeGreaterThan(0);
  });

  it('holds no absolute path', () => {
    const text = readFileSync(SCAFFOLD_LIST_FILE, 'utf8');
    expect(text).not.toMatch(/\/(Users|home|private|var|tmp)\//);
    expect(text).not.toContain('link:');
  });
});

describe('the run ledger check', () => {
  const REQUIRED = ['make:quality:server/server', 'make:quality:server/worker'];

  function entry(executed: readonly string[], discovered = executed): LedgerEntry {
    return {
      ciStepsDiscovered: discovered,
      ciStepsExecuted: executed,
      copies: 1,
      copyMs: 10,
      copiesByTest: {},
      testsPassed: 3,
    };
  }

  it('passes a ledger that executed every required and discovered step', () => {
    const ledger: Ledger = { 'acceptance/tests/run-ci-execution.acceptance.test.ts': entry(REQUIRED) };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([]);
  });

  it('fails a ledger whose CI-step slot executed nothing', () => {
    const ledger: Ledger = {
      'acceptance/tests/run-ci-execution.acceptance.test.ts': entry(
        ['make:quality:server/server', 'project-script:db:check:.'],
        [...REQUIRED, 'project-script:db:check:.'],
      ),
    };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([
      'required CI step make:quality:server/worker was executed by no run',
    ]);
  });

  it('fails a discovered step no slot executed', () => {
    const ledger: Ledger = {
      'acceptance/tests/run-ci-execution.acceptance.test.ts': entry(REQUIRED, [
        ...REQUIRED,
        'project-script:db:check:.',
      ]),
    };
    expect(ledgerProblems([ledger], REQUIRED)).toEqual([
      'CI step project-script:db:check:. was discovered but no slot executed it',
    ]);
  });

  it('checks two ledgers as their union', () => {
    const file = 'acceptance/tests/run-ci-execution.acceptance.test.ts';
    const shard1: Ledger = { [file]: entry(['make:quality:server/server'], REQUIRED) };
    const shard2: Ledger = { [file]: entry(['make:quality:server/worker'], REQUIRED) };
    expect(ledgerProblems([shard1], REQUIRED)).not.toEqual([]);
    expect(ledgerProblems([shard2], REQUIRED)).not.toEqual([]);
    expect(ledgerProblems([shard1, shard2], REQUIRED)).toEqual([]);
  });

  it('fails a run that holds no CI-step file at all', () => {
    const ledger: Ledger = { 'acceptance/tests/structure-a.acceptance.test.ts': entry([]) };
    expect(ledgerProblems([ledger], REQUIRED)).toHaveLength(2);
  });
});
