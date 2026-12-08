#!/usr/bin/env tsx
/**
 * The acceptance parity guard's committed records, read fresh and compared.
 *
 *   tsx scripts/acceptance-inventory.ts check            fail on any line that differs
 *   tsx scripts/acceptance-inventory.ts check --base <ref>
 *                                                        also compare <ref>'s inventory through the renames map
 *   tsx scripts/acceptance-inventory.ts check --acceptance-listing <file>
 *                                                        take the acceptance tests from `collect --out <file>`
 *   tsx scripts/acceptance-inventory.ts collect [--out <file>]
 *                                                        list the acceptance suite; a collection error fails it
 *   tsx scripts/acceptance-inventory.ts write            rewrite both records
 *   tsx scripts/acceptance-inventory.ts ledger-check --selected '<files>' <ledger.json>...
 *   tsx scripts/acceptance-inventory.ts run-record --tree <tree> --out <record.json> <ledger.json>...
 *
 * `acceptance/inventory/inventory.json` lists the test IDs of every vitest
 * config (`vitest list` per config, the contract config included), every
 * `RUN_ROWS` key with its later-instance flag, the CI steps `run-ci-execution`
 * requires, and the scenario slugs. `acceptance/inventory/scaffold-list.json`
 * lists, per structure scenario, every generated file with its SHA-256, taken
 * before any local `link:` rewrite.
 *
 * A removed test is a `-` line in the check's output and in the PR's diff; a
 * renamed one is a `-` and a `+`. Never hand-merge either file: rebase and run
 * `write`.
 *
 * The inventory's `renames` section maps each old test ID and row key to its
 * new one (and an old section name to its new one). `write` keeps it as
 * committed. `check --base <ref>` applies it to `<ref>`'s inventory and lists
 * every test ID, row key, CI step or scenario added or removed, and every
 * changed later-instance flag, so a rename's diff shows only what really
 * changed. A PR that changes the map fails on any such line: a rename moves
 * names and nothing else. A PR that leaves the map as `<ref>` holds it gets
 * the list as a report.
 *
 * `ledger-check` takes the run's selection (`acceptance/selection.ts`), its acceptance files space-separated, and
 * requires only the CI steps a selected file pins (`RequiredCiStep.pinnedBy`): a run that selected no
 * `run-ci-execution` file checks none, and a run that selected everything, the nightly's and every `full: true`
 * one's, checks them all.
 *
 * `collect` lists the acceptance suite as the inventory reads it and prints the test IDs. With `--out` it also keeps
 * the listing, and `check --acceptance-listing` reads that file in place of listing the suite again: the parity job
 * collects first and checks after, and listing the suite a second time cost it about 70 s (gco-devkit#1340). Without
 * the flag, `check` lists the suite itself.
 *
 * `run-record` writes what one CI run's ledgers show it ran: `{ "full": true|false, "tree": <tree>, "missing": [...] }`.
 * A run is full when every file a full run holds (`fullRunFiles`) has a ledger entry. CI uploads the record as
 * `acceptance-full-<tree>` or `acceptance-partial-<tree>`, and the nightly's lookup reads the first name
 * (`acceptance-changes.mjs`).
 */

import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { normalizeGateReasons } from '../acceptance/harness/capabilities.js';
import { INSTALL_MODE_VARIABLE } from '../acceptance/harness/cli-e2e-install-mode.js';
import { ledgerProblems, REQUIRED_CI_STEPS, requiredForSelection, type Ledger } from '../acceptance/harness/ledger.js';
import { generatedFileHashes } from '../acceptance/harness/structural.js';
import { runRowKeys } from '../acceptance/harness/run.js';
import { cleanupAll } from '../acceptance/harness/workspace.js';
import { SCENARIOS } from '../acceptance/scenarios.js';
import { SCAFFOLD_LIST_PATH, type ScaffoldList } from '../acceptance/selection.js';
import { fullRunFiles, suiteFiles } from './acceptance-shards.mjs';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const INVENTORY_DIR = path.join(PACKAGE_ROOT, 'acceptance', 'inventory');
export const INVENTORY_PATH = path.join(INVENTORY_DIR, 'inventory.json');
const SCAFFOLD_LIST_FILE = path.join(PACKAGE_ROOT, '..', '..', SCAFFOLD_LIST_PATH);

/**
 * The inventory section that holds the row keys, each as `<family>/<key> laterInstances=<flag>`, with ` localized=true`
 * after the flag on a row that needs the Worker i18n part, and ` http=true` after it on a row that needs an HTTP worker.
 */
export const ROWS_SECTION = 'runRows';

/** Old name → new name, per kind. Only the committed inventory carries it; the suite does not produce it. */
export interface Renames {
  /** Inventory section names. */
  readonly sections?: Readonly<Record<string, string>>;
  /** Test IDs, in any `tests` section. */
  readonly tests?: Readonly<Record<string, string>>;
  /** Row keys, `<family>/<key>`. */
  readonly rows?: Readonly<Record<string, string>>;
}

/** What the suite holds. Every array is sorted. */
export interface Inventory {
  readonly tests: {
    readonly default: readonly string[];
    readonly contract: readonly string[];
    readonly acceptance: readonly string[];
  };
  readonly runRows: readonly string[];
  readonly requiredCiSteps: readonly string[];
  readonly scenarios: readonly string[];
  readonly renames?: Renames;
}

/** An inventory-shaped record: sections of string arrays, or of named string arrays. */
export type InventoryRecord = object;

/** A record's sections by name. */
function sectionsOf(doc: InventoryRecord): Record<string, unknown> {
  return doc as Record<string, unknown>;
}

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
    await listAll(config, env, out);
    return testIds(JSON.parse(await readFile(out, 'utf8')) as ListedTest[]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * cli.e2e registers one of two install proofs by `cliE2eInstallMode`, which reads the head ref and
 * `GCO_CLI_E2E_INSTALL`. Every listing clears both, so the inventory holds the linked proof on every host and every
 * PR, create-gco-app's release PR included. The release gate, not the inventory, requires the registry proof.
 */
const INSTALL_MODE_LIST_ENV = { GITHUB_HEAD_REF: '', [INSTALL_MODE_VARIABLE]: '' } as const;

/** Write `config`'s listing, skipped tests included, to `out`; it rejects on a collection error. */
async function listAll(config: string, env: NodeJS.ProcessEnv, out: string): Promise<void> {
  await run('pnpm', ['exec', 'tsx', path.join('scripts', 'vitest-list-all.ts'), config, out], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, ...INSTALL_MODE_LIST_ENV, ...env },
    maxBuffer: 256 * 1024 * 1024,
  });
}

/** A listing's test IDs, sorted. */
function testIds(listed: readonly ListedTest[]): string[] {
  return listed
    .map((test) => {
      const id = `${path.relative(PACKAGE_ROOT, test.file)} > ${normalizeGateReasons(test.name)}`;
      return test.projectName ? `${test.projectName}|${id}` : id;
    })
    .sort();
}

/**
 * The env the acceptance suite is listed under, by `collect` and by `check` alike, so a kept listing holds what
 * `check` would list. Collection only: no shared scaffold is built for a list. No lane, so every file is listed.
 * Collection executes nothing, so one probe per capability serves every fork (harness/capabilities.ts).
 */
export const ACCEPTANCE_LIST_ENV = {
  GCO_SKIP_SHARED_SCAFFOLDS: '1',
  GCO_ACCEPTANCE_LANE: '',
  GCO_ACCEPTANCE_PROBE_ONCE: '1',
} as const;

/**
 * The acceptance suite's test IDs: read from `listing`, which `collect --out` wrote earlier in the same job, or
 * listed now through `list` when there is none. A missing listing fails: the collect step that writes it failed or
 * did not run, and listing the suite here instead would hide that the reuse broke.
 */
export async function acceptanceTests(listing?: string, list: typeof listTests = listTests): Promise<string[]> {
  if (listing === undefined) return list(VITEST_CONFIGS.acceptance, ACCEPTANCE_LIST_ENV);
  let raw: string;
  try {
    raw = await readFile(listing, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    throw new Error(`${listing}: no acceptance listing; \`collect --out ${listing}\` writes it, so it failed or did not run`);
  }
  return testIds(JSON.parse(raw) as ListedTest[]);
}

/**
 * The `collect` mode: list the acceptance suite, print its test IDs, and with `out` keep the listing there for
 * `check --acceptance-listing`. A stale file at `out` is removed first, so a failed collection leaves none behind.
 * `write` writes a config's listing to a file and rejects on a collection error; tests pass their own.
 */
export async function collect(out?: string, write: typeof listAll = listAll): Promise<number> {
  let ids: string[];
  if (out === undefined) {
    ids = await acceptanceTests();
  } else {
    await rm(out, { force: true });
    await write(VITEST_CONFIGS.acceptance, ACCEPTANCE_LIST_ENV, out);
    ids = await acceptanceTests(out);
  }
  for (const id of ids) console.log(id);
  console.log(`${String(ids.length)} acceptance tests collected`);
  return 0;
}

/** `check`'s flags, each optional and given at most once; undefined on anything else. */
export function parseCheckArgs(args: readonly string[]): { base?: string; listing?: string } | undefined {
  const parsed: { base?: string; listing?: string } = {};
  for (let i = 0; i < args.length; i += 2) {
    const [flag, value] = [args[i], args[i + 1]];
    if (!value || value.startsWith('--')) return undefined;
    if (flag === '--base' && parsed.base === undefined) parsed.base = value;
    else if (flag === '--acceptance-listing' && parsed.listing === undefined) parsed.listing = value;
    else return undefined;
  }
  return parsed;
}

/** Every vitest config in the package, by inventory section. A unit test pins it to the files on disk. */
export const VITEST_CONFIGS = {
  default: 'vitest.config.ts',
  contract: 'vitest.contract.config.ts',
  acceptance: 'vitest.acceptance.config.ts',
} as const satisfies Record<keyof Inventory['tests'], string>;

/** Read the inventory from the suite as it is now. */
export async function readInventory(acceptanceListing?: string): Promise<Inventory> {
  return {
    tests: {
      default: await listTests(VITEST_CONFIGS.default),
      contract: await listTests(VITEST_CONFIGS.contract),
      acceptance: await acceptanceTests(acceptanceListing),
    },
    runRows: runRowKeys().sort(),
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

/** `<family>/<key> laterInstances=<flag>` split into the key and the flag text, any ` localized=true` or ` http=true` in it. */
function splitRow(line: string): [key: string, flag: string] {
  const at = line.lastIndexOf(' laterInstances=');
  return at < 0 ? [line, ''] : [line.slice(0, at), line.slice(at + ' laterInstances='.length)];
}

function mapItems(value: unknown, map: (item: string) => string): unknown {
  if (Array.isArray(value)) return value.map((item) => map(String(item)));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapItems(v, map)]));
  }
  return value;
}

/**
 * `base` with every section name, test ID and row key the map names replaced
 * by its new one. Its own `renames` section is dropped: the map applied is the
 * one passed in.
 */
export function applyRenames(base: InventoryRecord, renames: Renames): InventoryRecord {
  const sections = renames.sections ?? {};
  const tests = renames.tests ?? {};
  const rows = renames.rows ?? {};
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(sectionsOf(base))) {
    if (name === 'renames') continue;
    const section = sections[name] ?? name;
    if (section === 'tests') {
      out[section] = mapItems(value, (id) => tests[id] ?? id);
    } else if (section === ROWS_SECTION) {
      out[section] = mapItems(value, (line) => {
        const [key, flag] = splitRow(line);
        return flag ? `${rows[key] ?? key} laterInstances=${flag}` : (rows[key] ?? key);
      });
    } else {
      out[section] = value;
    }
  }
  return out;
}

/** The row section's keys alone, so a changed flag is not read as a removed and an added row. */
function rowKeysOnly(record: InventoryRecord): [Record<string, unknown>, Map<string, string>] {
  const flags = new Map<string, string>();
  const doc = sectionsOf(record);
  const rows = doc[ROWS_SECTION];
  if (!Array.isArray(rows)) return [doc, flags];
  const keys = rows.map((line) => {
    const [key, flag] = splitRow(String(line));
    flags.set(key, flag);
    return key;
  });
  return [{ ...doc, [ROWS_SECTION]: keys }, flags];
}

/**
 * What `fresh` holds that the mapped `base` does not, and the reverse: `- ` a
 * removed and `+ ` an added test ID, row key, CI step or scenario, and `~ ` a
 * row whose later-instance flag, localized mark or http mark changed. Empty when the two hold the same.
 */
export function mappedDiff(mappedBase: InventoryRecord, fresh: InventoryRecord): string[] {
  const strip = (record: InventoryRecord): InventoryRecord =>
    Object.fromEntries(Object.entries(sectionsOf(record)).filter(([name]) => name !== 'renames'));
  const [baseKeys, baseFlags] = rowKeysOnly(strip(mappedBase));
  const [freshKeys, freshFlags] = rowKeysOnly(strip(fresh));
  const lines = diffLines(recordLines(baseKeys), recordLines(freshKeys));
  for (const [key, flag] of [...freshFlags].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const before = baseFlags.get(key);
    if (before !== undefined && before !== flag) {
      lines.push(`~ ${ROWS_SECTION}: ${key} laterInstances ${before} -> ${flag}`);
    }
  }
  return lines;
}

/**
 * Why the map is not one-to-one against the suite: two old names mapped to one
 * new name, a name mapped to itself, or an old name the suite still holds
 * (the map would then hide a test that is still there under its old name).
 */
export function renameProblems(renames: Renames, fresh: InventoryRecord): string[] {
  const [freshKeys] = rowKeysOnly(fresh);
  const held = {
    tests: new Set(
      recordLines(freshKeys['tests']).map((line) => line.slice(line.indexOf(': ') + 2)),
    ),
    rows: new Set((freshKeys[ROWS_SECTION] as string[] | undefined) ?? []),
  };
  const problems: string[] = [];
  for (const kind of ['tests', 'rows'] as const) {
    const noun = kind === 'tests' ? 'ID' : 'key';
    const firstOld = new Map<string, string>();
    for (const [old, now] of Object.entries(renames[kind] ?? {})) {
      const earlier = firstOld.get(now);
      if (earlier !== undefined) problems.push(`renames.${kind}: ${earlier} and ${old} both map to ${now}`);
      else firstOld.set(now, old);
      if (old === now) problems.push(`renames.${kind}: ${old} maps to itself`);
      else if (held[kind].has(old)) {
        problems.push(`renames.${kind}: ${old} is an old ${noun} the suite still holds`);
      }
    }
  }
  return problems;
}

/** The inventory `ref` holds, read with `git show`. */
async function readBaseInventory(ref: string): Promise<InventoryRecord> {
  const spec = `${ref}:./${path.relative(PACKAGE_ROOT, INVENTORY_PATH)}`;
  const { stdout } = await run('git', ['show', spec], {
    cwd: PACKAGE_ROOT,
    maxBuffer: 256 * 1024 * 1024,
  });
  return JSON.parse(stdout) as InventoryRecord;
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

/** The fresh inventory with the committed `renames` map kept: the suite does not produce the map. */
export function withCommittedRenames(fresh: Inventory, committed: Partial<Inventory>): Inventory {
  return committed.renames ? { ...fresh, renames: committed.renames } : fresh;
}

async function check(base?: string, acceptanceListing?: string): Promise<number> {
  let failed = false;
  const committed = (await readCommitted(INVENTORY_PATH)) as Partial<Inventory>;
  const renames = committed.renames ?? {};
  const fresh = await readInventory(acceptanceListing);
  // The map is committed data the suite does not produce, so the fresh read carries the committed one.
  const records: [string, unknown, unknown][] = [
    [INVENTORY_PATH, committed, withCommittedRenames(fresh, committed)],
    [SCAFFOLD_LIST_FILE, await readCommitted(SCAFFOLD_LIST_FILE), await readScaffoldList()],
  ];
  for (const [file, before, now] of records) {
    const diff = diffLines(recordLines(before), recordLines(now));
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
  const problems = renameProblems(renames, fresh);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) failed = true;
  if (base !== undefined && (await mappedCheck(base, renames, fresh)) !== 0) failed = true;
  return failed ? 1 : 0;
}

/** What the mapped check found: its lines, whether the PR changes the map, and the exit code. */
export interface MappedVerdict {
  readonly lines: readonly string[];
  readonly renaming: boolean;
  readonly exit: 0 | 1;
}

/**
 * The `--base` decision. A PR whose map differs from the base's is a renaming
 * PR and fails on any line; any other PR gets the lines as a report.
 */
export function mappedVerdict(baseDoc: InventoryRecord, renames: Renames, fresh: InventoryRecord): MappedVerdict {
  const lines = mappedDiff(applyRenames(baseDoc, renames), fresh);
  const renaming = !isDeepStrictEqual(sectionsOf(baseDoc)['renames'] ?? {}, renames);
  return { lines, renaming, exit: renaming && lines.length > 0 ? 1 : 0 };
}

/** The `--base` half of `check`: 0 when it passes, 1 when a renaming PR lists a line. */
async function mappedCheck(ref: string, renames: Renames, fresh: Inventory): Promise<number> {
  const { lines, renaming, exit } = mappedVerdict(await readBaseInventory(ref), renames, fresh);
  const header = `${ref}'s inventory through the renames map, against the suite`;
  if (lines.length === 0) {
    console.log(`${header}: no test, row, CI step or scenario added or removed, and no later-instance flag changed`);
    return exit;
  }
  const log = renaming ? console.error : console.log;
  log(`${header}: ${lines.length} line(s) (- removed, + added, ~ flag changed):`);
  for (const line of lines) log(`  ${line}`);
  if (renaming) {
    console.error(
      'This change edits the renames map, so it may move names only: map every old ID and key ' +
        'to its new one, and move any other change to a PR of its own.',
    );
  } else {
    console.log(`The renames map is as ${ref} holds it, so these lines are a report, not a failure.`);
  }
  return exit;
}

async function write(): Promise<number> {
  const committed = (await readCommitted(INVENTORY_PATH)) as Partial<Inventory>;
  await writeFile(INVENTORY_PATH, serialize(withCommittedRenames(await readInventory(), committed)));
  await writeFile(SCAFFOLD_LIST_FILE, serialize(await readScaffoldList()));
  console.log(`wrote ${path.relative(PACKAGE_ROOT, INVENTORY_PATH)} and ${path.relative(PACKAGE_ROOT, SCAFFOLD_LIST_FILE)}`);
  return 0;
}

/**
 * The `ledger-check` mode: 0 when the union passes, 1 on a problem, 2 on a usage or inventory error. `args` is
 * `--selected '<files>'` and then the ledgers.
 */
export async function ledgerCheck(
  args: readonly string[],
  inventoryPath: string = INVENTORY_PATH,
): Promise<number> {
  const [flag, selectedList, ...files] = args;
  if (flag !== '--selected' || selectedList === undefined) {
    console.error("acceptance:ledger:check: usage: --selected '<files>' <ledger.json>...");
    return 2;
  }
  if (files.length === 0) {
    console.error('acceptance:ledger:check: name one or more ledger files');
    return 2;
  }
  const selected = selectedList.split(/\s+/).filter((f) => f !== '');
  const ledgers: Ledger[] = [];
  for (const file of files) {
    ledgers.push(JSON.parse(await readFile(file, 'utf8')) as Ledger);
  }
  const { requiredCiSteps } = (await readCommitted(inventoryPath)) as Partial<Inventory>;
  if (!requiredCiSteps) {
    console.error(`${path.relative(PACKAGE_ROOT, inventoryPath)} lists no requiredCiSteps`);
    return 2;
  }
  const required = requiredForSelection(requiredCiSteps, selected);
  console.log(
    `${String(selected.length)} selected file(s) pin ${String(required.length)} of ${String(requiredCiSteps.length)} required CI step(s)`,
  );
  const problems = ledgerProblems(ledgers, required);
  if (problems.length === 0) {
    console.log(`${files.length} ledger(s): every required and discovered CI step executed`);
    return 0;
  }
  for (const problem of problems) console.error(problem);
  return 1;
}

/** What one run's ledgers show it ran. */
export interface RunRecord {
  readonly full: boolean;
  readonly tree: string;
  /** The files a full run holds that have no ledger entry, sorted. */
  readonly missing: readonly string[];
}

/** The record of a run whose ledgers are `ledgers`, against the files a full run holds. */
export function runRecord(ledgers: readonly Ledger[], expected: readonly string[], tree: string): RunRecord {
  const ran = new Set(ledgers.flatMap((ledger) => Object.keys(ledger)));
  const missing = expected.filter((file) => !ran.has(file)).sort();
  return { full: missing.length === 0, tree, missing };
}

/** The `run-record` mode: 0 once the record is written, full or not; 2 on a usage error. */
export async function runRecordMode(
  args: readonly string[],
  expected: readonly string[] = fullRunFiles(suiteFiles()),
): Promise<number> {
  const [treeFlag, tree, outFlag, out, ...files] = args;
  if (treeFlag !== '--tree' || !tree || !/^[0-9a-f]{40,64}$/.test(tree) || outFlag !== '--out' || !out || files.length === 0) {
    console.error('usage: acceptance-inventory.ts run-record --tree <tree sha> --out <record.json> <ledger.json>...');
    return 2;
  }
  const ledgers: Ledger[] = [];
  for (const file of files) ledgers.push(JSON.parse(await readFile(file, 'utf8')) as Ledger);
  const record = runRecord(ledgers, expected, tree);
  await writeFile(out, `${JSON.stringify(record, null, 2)}\n`);
  console.log(
    record.full
      ? `full run of tree ${tree}: every one of ${String(expected.length)} files has a ledger entry`
      : `partial run of tree ${tree}: no ledger entry for ${record.missing.join(', ')}`,
  );
  return 0;
}

async function main(argv: readonly string[]): Promise<number> {
  const [mode, ...rest] = argv;
  if (mode === 'check') {
    const args = parseCheckArgs(rest);
    if (args) return check(args.base, args.listing);
  }
  if (mode === 'collect') {
    if (rest.length === 0) return collect();
    if (rest.length === 2 && rest[0] === '--out' && rest[1]) return collect(rest[1]);
  }
  if (mode === 'write') return write();
  if (mode === 'ledger-check') return ledgerCheck(rest);
  if (mode === 'run-record') return runRecordMode(rest);
  console.error(
    "usage: acceptance-inventory.ts check [--base <ref>] [--acceptance-listing <file>] | collect [--out <file>] | write | ledger-check --selected '<files>' <ledger.json>... | run-record ...",
  );
  return 2;
}

const entrypoint = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entrypoint === import.meta.filename) {
  // `generatedFileHashes` removes each scenario, but not the suite root they share (gco-devkit#536).
  main(process.argv.slice(2))
    .finally(cleanupAll)
    .then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
