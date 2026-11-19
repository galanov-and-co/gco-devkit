/**
 * Test helpers: a database package in a temp directory whose imports resolve to this package's
 * own drizzle-orm and drizzle-kit, schema steps generated in turn through `generate()` or the
 * built CLI (under a pseudo-terminal when drizzle-kit asks about a rename), and the tree hash
 * the "tree unchanged" assertions compare.
 */
import pty from '@lydell/node-pty';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDrizzleKitRunner, generate, type DrizzleKitRun } from '../src/generate.js';
import { recordTree } from '../src/tree.js';

export const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const NODE_MODULES = path.join(PACKAGE_DIR, 'node_modules');
export const BIN_DIR = path.join(NODE_MODULES, '.bin');
export const DRIZZLE_KIT = path.join(BIN_DIR, 'drizzle-kit');
export const CLI = path.join(PACKAGE_DIR, 'dist', 'cli.js');
export const FIXTURES = path.join(PACKAGE_DIR, 'tests', 'fixtures');

/** The template's drizzle config, with the variants the config-variant cases set. */
export interface DbOptions {
  prefix?: 'timestamp' | 'index';
  breakpoints?: boolean;
  schemas?: string[];
}

export interface Db {
  root: string;
  options: Required<DbOptions>;
  schemaDir: (schema?: string) => string;
  migrationsDir: (schema?: string) => string;
}

const created: string[] = [];

export function makeDb(options: DbOptions = {}): Db {
  const full: Required<DbOptions> = {
    prefix: options.prefix ?? 'timestamp',
    breakpoints: options.breakpoints ?? true,
    schemas: options.schemas ?? ['public'],
  };
  const root = mkdtempSync(path.join(tmpdir(), 'd1-migrate-test-'));
  created.push(root);
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'));
  const breakpoints = full.breakpoints ? '' : 'breakpoints: false, ';
  let toml = '';
  for (const schema of full.schemas) {
    const dir = path.join(root, schema);
    mkdirSync(path.join(dir, 'migrations'), { recursive: true });
    writeFileSync(
      path.join(dir, 'drizzle.config.ts'),
      `import { defineConfig } from 'drizzle-kit';\n\nexport default defineConfig({\n  dialect: 'sqlite',\n  schema: './schema.ts',\n  out: './migrations',\n  ${breakpoints}migrations: {\n    prefix: '${full.prefix}',\n  },\n});\n`,
    );
    toml += `[[d1_databases]]\nbinding = "DB_${schema.toUpperCase()}"\ndatabase_name = "test-${schema}"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\nmigrations_dir = "./${schema}/migrations"\n\n`;
  }
  writeFileSync(path.join(root, 'wrangler.toml'), `name = "d1-migrate-test"\n\n${toml}`);
  return {
    root,
    options: full,
    schemaDir: (schema = full.schemas[0] ?? 'public') => path.join(root, schema),
    migrationsDir: (schema = full.schemas[0] ?? 'public') => path.join(root, schema, 'migrations'),
  };
}

/** Removes every temp directory `makeDb` made. */
export function cleanupDbs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export type Action = 'cascade' | 'set null' | 'no action';
export const ACTIONS: Action[] = ['cascade', 'set null', 'no action'];

/** Writes `tests/fixtures/<fixture>/<step>.ts` as the schema, its `__A__` set to `action`. */
export function writeSchema(db: Db, fixture: string, step: number, action: Action = 'cascade', schema?: string): void {
  const source = readFileSync(path.join(FIXTURES, fixture, `${step}.ts`), 'utf8');
  writeFileSync(path.join(db.schemaDir(schema), 'schema.ts'), source.replaceAll('__A__', action));
}

/** Waits until the wall clock enters a new second, since the `timestamp` prefix is cut to the second. */
export async function nextSecond(db: Db): Promise<void> {
  if (db.options.prefix !== 'timestamp') return;
  const meta = path.join(db.migrationsDir(), 'meta');
  if (!existsSync(meta) || readdirSync(meta).every((f) => f.startsWith('_'))) return;
  const wait = 1000 - (Date.now() % 1000) + 20;
  await new Promise((resolve) => setTimeout(resolve, wait));
}

/** Every path under `dir` with its sha256, and every directory. */
export function treeHash(dir: string): Record<string, string> {
  const record = recordTree(dir);
  const out: Record<string, string> = {};
  for (const [rel, bytes] of record.files) out[rel] = createHash('sha256').update(bytes).digest('hex');
  for (const rel of record.dirs) out[`${rel}/`] = 'dir';
  return out;
}

/** The migration files drizzle-kit wrote, by name, as they stood right after its run. */
export type Written = Record<string, string>;

export interface StepResult {
  code: number;
  /** d1-migrate's own lines (in-process) or the whole terminal output (CLI). */
  output: string;
  /** drizzle-kit's stderr (in-process runs only). */
  drizzleStderr: string;
  /** How many times drizzle-kit ran (in-process runs only). */
  calls: number;
  /** The `.sql` files present right after drizzle-kit ran, before any restore (in-process runs only). */
  written: Written;
  /** The schema directory's tree hash just before the run, after the step's schema.ts was written. */
  before?: Record<string, string>;
}

function sqlFiles(dir: string): Written {
  const out: Written = {};
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.sql')) out[name] = readFileSync(path.join(dir, name), 'utf8');
  }
  return out;
}

/** `generate()` in-process with the pinned drizzle-kit, its runs counted and its output kept. */
export async function generateInProcess(db: Db): Promise<StepResult> {
  const real = createDrizzleKitRunner(DRIZZLE_KIT);
  let calls = 0;
  let drizzleStderr = '';
  const written: Written = {};
  const lines: string[] = [];
  const code = await generate(db.root, {
    runDrizzleKit: async (dir) => {
      calls++;
      const run: DrizzleKitRun = await real(dir);
      drizzleStderr += run.stderr;
      Object.assign(written, sqlFiles(path.join(dir, 'migrations')));
      return run;
    },
    writeError: (text) => lines.push(text),
    writeOut: () => undefined,
  });
  return { code, output: lines.join('\n'), drizzleStderr, calls, written };
}

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g');
export const RENAME = `${ESC}[B\r`;
export const CREATE = '\r';

function env(): NodeJS.ProcessEnv {
  return { ...process.env, PATH: `${BIN_DIR}${path.delimiter}${process.env['PATH'] ?? ''}`, NO_COLOR: '1' };
}

/**
 * The rename questions drizzle-kit has asked so far. drizzle-kit redraws a question after its
 * answer, so a question counts once; a half-drawn one has no `?` yet and does not count.
 */
export function promptsAsked(output: string): number {
  return new Set(output.match(/Is [^\r\n?]+ created or renamed from another (?:table|column)\?/g)).size;
}

/**
 * Runs `command args` from `cwd` under a pseudo-terminal and answers each rename prompt with
 * the next of `keys`. Returns the exit code and the terminal output, escape codes removed.
 */
export function runUnderPty(command: string, args: string[], cwd: string, keys: string[]): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const term = pty.spawn(command, args, { cwd, cols: 200, rows: 50, env: env() });
    let raw = '';
    let answered = 0;
    term.onData((data) => {
      raw += data;
      const asked = promptsAsked(raw.replace(ANSI, ''));
      if (asked > answered && answered < keys.length) {
        const key = keys[answered] ?? CREATE;
        answered++;
        setTimeout(() => term.write(key), 150);
      }
    });
    term.onExit(({ exitCode }) => resolve({ code: exitCode, output: raw.replace(ANSI, '') }));
  });
}

/** The built CLI's `generate` under a pty, its prompts answered with `keys`. */
export async function generateUnderPty(db: Db, keys: string[]): Promise<StepResult> {
  const { code, output } = await runUnderPty(process.execPath, [CLI, 'generate'], db.root, keys);
  return { code, output, drizzleStderr: '', calls: -1, written: {} };
}

/** The built CLI with stdin ignored (no terminal), as a CI job or a piped shell runs it. */
export function runCli(db: Db, args: string[]): { code: number; stdout: string; stderr: string } {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    cwd: db.root,
    env: env(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { code: run.status ?? 1, stdout: run.stdout, stderr: run.stderr };
}

/**
 * One schema step: writes the fixture's step and generates it, under a pty when `keys` are
 * given (drizzle-kit asks about a rename), otherwise in-process.
 */
export async function step(
  db: Db,
  fixture: string,
  n: number,
  { action = 'cascade', keys }: { action?: Action; keys?: string[] } = {},
): Promise<StepResult> {
  await nextSecond(db);
  writeSchema(db, fixture, n, action);
  const before = treeHash(db.schemaDir());
  const result = keys ? await generateUnderPty(db, keys) : await generateInProcess(db);
  return { ...result, before };
}

/**
 * The migration drizzle-kit writes for a step with no guard: a copy of the package generated
 * with the bare drizzle-kit (under a pty when `keys` are given); the copy is removed.
 */
export async function unguardedSql(db: Db, fixture: string, n: number, action: Action, keys: string[] = []): Promise<string> {
  const copy = mkdtempSync(path.join(tmpdir(), 'd1-migrate-unguarded-'));
  try {
    cpSync(db.root, copy, { recursive: true, verbatimSymlinks: true });
    const schemaDir = path.join(copy, 'public');
    const before = new Set(Object.keys(sqlFiles(path.join(schemaDir, 'migrations'))));
    await nextSecond(db);
    const source = readFileSync(path.join(FIXTURES, fixture, `${n}.ts`), 'utf8');
    writeFileSync(path.join(schemaDir, 'schema.ts'), source.replaceAll('__A__', action));
    const run = await runUnderPty(DRIZZLE_KIT, ['generate', '--config', './drizzle.config.ts'], schemaDir, keys);
    const after = sqlFiles(path.join(schemaDir, 'migrations'));
    const added = Object.keys(after).filter((name) => !before.has(name));
    if (added.length !== 1) throw new Error(`expected one new migration, got ${added.join(', ')}:\n${run.output}`);
    return after[added[0] ?? ''] ?? '';
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** Generates steps 1..n-1 of a fixture, each accepted, so the tests start from step n. */
export async function generateUpTo(
  db: Db,
  fixture: string,
  n: number,
  action: Action = 'cascade',
): Promise<void> {
  for (let i = 1; i < n; i++) {
    const result = await step(db, fixture, i, { action });
    if (result.code !== 0) throw new Error(`step ${i} of ${fixture} failed:\n${result.output}`);
  }
}

/** Spawns a command and resolves with its exit code and output (no shell). */
export function run(command: string, args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => (stdout += c.toString()));
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
