#!/usr/bin/env tsx
/**
 * The acceptance parity guard's committed records, read fresh and compared.
 *
 *   tsx scripts/acceptance-inventory.ts check            fail on any line that differs
 *   tsx scripts/acceptance-inventory.ts write            rewrite both records
 *   tsx scripts/acceptance-inventory.ts ledger-check <ledger.json>...
 *
 * `acceptance/inventory/inventory.json` lists the test IDs of every vitest
 * config (`vitest list` per config, the contract config included), every
 * `T3_ROWS` key with its later-instance flag, the CI steps `t3-ci-execution`
 * requires, and the scenario slugs. `acceptance/inventory/scaffold-list.json`
 * lists, per structure scenario, every generated file with its SHA-256, taken
 * before any local `link:` rewrite.
 *
 * A removed test is a `-` line in the check's output and in the PR's diff; a
 * renamed one is a `-` and a `+`. Never hand-merge either file: rebase and run
 * `write`.
 */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { normalizeGateReasons } from '../acceptance/harness/capabilities.js';
import { ledgerProblems, REQUIRED_CI_STEPS, type Ledger } from '../acceptance/harness/ledger.js';
import { generatedFileHashes } from '../acceptance/harness/structural.js';
import { t3RowKeys } from '../acceptance/harness/t3.js';
import { SCENARIOS } from '../acceptance/scenarios.js';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const INVENTORY_DIR = path.join(PACKAGE_ROOT, 'acceptance', 'inventory');
export const INVENTORY_PATH = path.join(INVENTORY_DIR, 'inventory.json');
export const SCAFFOLD_LIST_PATH = path.join(INVENTORY_DIR, 'scaffold-list.json');

/** What the suite holds. Every array is sorted. */
export interface Inventory {
  readonly tests: {
    readonly default: readonly string[];
    readonly contract: readonly string[];
    readonly acceptance: readonly string[];
  };
  readonly t3Rows: readonly string[];
  readonly requiredCiSteps: readonly string[];
  readonly scenarios: readonly string[];
}

/** Per scenario slug, `<path> <sha256>` for every generated file. */
export type ScaffoldList = Record<string, readonly string[]>;

interface ListedTest {
  readonly name: string;
  readonly file: string;
  readonly projectName?: string;
}

const run = promisify(execFile);

/**
 * Test IDs a vitest config collects: `[<project>|]<file> > <full name>`, sorted.
 *
 * Two things would make the IDs depend on the host, and both are taken out:
 * `vitest list` drops a test gated off by a missing capability, so the
 * listing goes through `vitest-list-all.ts`, which keeps skipped tests; and a
 * title carries its gate's reason, which names what the host lacks, so every
 * reason reads `<gate>`.
 */
export async function listTests(config: string, env: NodeJS.ProcessEnv = {}): Promise<string[]> {
  // A private directory: the JSON never lands on a path another run writes.
  const dir = await mkdtemp(path.join(tmpdir(), 'cga-acceptance-inventory-'));
  try {
    const out = path.join(dir, 'list.json');
    await run('pnpm', ['exec', 'tsx', path.join('scripts', 'vitest-list-all.ts'), config, out], {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, ...env },
      maxBuffer: 256 * 1024 * 1024,
    });
    const listed = JSON.parse(await readFile(out, 'utf8')) as ListedTest[];
    return listed
      .map((test) => {
        const id = `${path.relative(PACKAGE_ROOT, test.file)} > ${normalizeGateReasons(test.name)}`;
        return test.projectName ? `${test.projectName}|${id}` : id;
      })
      .sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Every vitest config in the package, by inventory section. A unit test pins it to the files on disk. */
export const VITEST_CONFIGS = {
  default: 'vitest.config.ts',
  contract: 'vitest.contract.config.ts',
  acceptance: 'vitest.acceptance.config.ts',
} as const satisfies Record<keyof Inventory['tests'], string>;

/** Read the inventory from the suite as it is now. */
export async function readInventory(): Promise<Inventory> {
  return {
    tests: {
      default: await listTests(VITEST_CONFIGS.default),
      contract: await listTests(VITEST_CONFIGS.contract),
      // Collection only: no shared scaffold is built for a list.
      acceptance: await listTests(VITEST_CONFIGS.acceptance, {
        GCO_SKIP_SHARED_SCAFFOLDS: '1',
      }),
    },
    t3Rows: t3RowKeys().sort(),
    requiredCiSteps: REQUIRED_CI_STEPS.map((step) => step.key).sort(),
    scenarios: SCENARIOS.map((scenario) => scenario.slug).sort(),
  };
}

/** Generate every structure scenario and hash its files. */
export async function readScaffoldList(): Promise<ScaffoldList> {
  const list: Record<string, readonly string[]> = {};
  for (const scenario of [...SCENARIOS].sort((a, b) => a.slug.localeCompare(b.slug))) {
    list[scenario.slug] = await generatedFileHashes(scenario);
  }
  return list;
}

/**
 * Flatten a record to `<key path>: <item>` lines, one per array item, so a diff
 * names the section a line belongs to and a trailing comma never moves.
 */
export function recordLines(doc: unknown, prefix = ''): string[] {
  if (Array.isArray(doc)) return doc.map((item) => `${prefix}: ${String(item)}`);
  if (doc !== null && typeof doc === 'object') {
    return Object.entries(doc).flatMap(([key, value]) =>
      recordLines(value, prefix ? `${prefix}.${key}` : key),
    );
  }
  return [`${prefix}: ${String(doc)}`];
}

/**
 * Lines removed from `committed` as `- <line>` and added in `fresh` as
 * `+ <line>`, counted as multisets so a duplicated test ID is a line too.
 */
export function diffLines(committed: readonly string[], fresh: readonly string[]): string[] {
  const count = new Map<string, number>();
  for (const line of committed) count.set(line, (count.get(line) ?? 0) + 1);
  for (const line of fresh) count.set(line, (count.get(line) ?? 0) - 1);
  const out: string[] = [];
  for (const [line, n] of [...count].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    for (let i = 0; i < Math.abs(n); i++) out.push(`${n > 0 ? '-' : '+'} ${line}`);
  }
  return out;
}

function serialize(doc: unknown): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

async function readCommitted(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}

async function check(): Promise<number> {
  let failed = false;
  const records: [string, unknown][] = [
    [INVENTORY_PATH, await readInventory()],
    [SCAFFOLD_LIST_PATH, await readScaffoldList()],
  ];
  for (const [file, fresh] of records) {
    const diff = diffLines(recordLines(await readCommitted(file)), recordLines(fresh));
    const name = path.relative(PACKAGE_ROOT, file);
    if (diff.length === 0) {
      console.log(`${name}: matches the suite`);
      continue;
    }
    failed = true;
    console.error(`${name}: ${diff.length} line(s) differ from the suite (- committed, + now):`);
    for (const line of diff) console.error(`  ${line}`);
  }
  if (failed) {
    console.error(
      'If the change is intended, run `pnpm acceptance:inventory:write` and commit the result.',
    );
  }
  return failed ? 1 : 0;
}

async function write(): Promise<number> {
  await writeFile(INVENTORY_PATH, serialize(await readInventory()));
  await writeFile(SCAFFOLD_LIST_PATH, serialize(await readScaffoldList()));
  console.log(`wrote ${path.relative(PACKAGE_ROOT, INVENTORY_PATH)} and ${path.relative(PACKAGE_ROOT, SCAFFOLD_LIST_PATH)}`);
  return 0;
}

/** The `ledger-check` mode: 0 when the union passes, 1 on a problem, 2 on a usage or inventory error. */
export async function ledgerCheck(
  files: readonly string[],
  inventoryPath: string = INVENTORY_PATH,
): Promise<number> {
  if (files.length === 0) {
    console.error('acceptance:ledger:check: name one or more ledger files');
    return 2;
  }
  const ledgers: Ledger[] = [];
  for (const file of files) {
    ledgers.push(JSON.parse(await readFile(file, 'utf8')) as Ledger);
  }
  const { requiredCiSteps } = (await readCommitted(inventoryPath)) as Partial<Inventory>;
  if (!requiredCiSteps) {
    console.error(`${path.relative(PACKAGE_ROOT, inventoryPath)} lists no requiredCiSteps`);
    return 2;
  }
  const problems = ledgerProblems(ledgers, requiredCiSteps);
  if (problems.length === 0) {
    console.log(`${files.length} ledger(s): every required and discovered CI step executed`);
    return 0;
  }
  for (const problem of problems) console.error(problem);
  return 1;
}

async function main(argv: readonly string[]): Promise<number> {
  const [mode, ...rest] = argv;
  if (mode === 'check') return check();
  if (mode === 'write') return write();
  if (mode === 'ledger-check') return ledgerCheck(rest);
  console.error('usage: acceptance-inventory.ts check | write | ledger-check <ledger.json>...');
  return 2;
}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entrypoint === import.meta.filename) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
