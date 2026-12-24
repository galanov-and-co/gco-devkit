import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeCompletions } from './complete.js';

const ENTRYPOINT = path.join(import.meta.dirname, '..', 'index.ts');
const TSX_BIN = path.join(
  import.meta.dirname,
  '..',
  '..',
  'node_modules',
  '.bin',
  'tsx',
);

interface CliResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

async function runCli(args: string[], opts: { cwd?: string } = {}): Promise<CliResult> {
  return new Promise((resolve) => {
    let resolvedExitCode: number | null = null;
    const child = execFile(
      TSX_BIN,
      [ENTRYPOINT, ...args],
      { cwd: opts.cwd ?? tmpdir(), timeout: 30_000 },
      (error, stdout, stderr) => {
        const exitCodeFromError = typeof (error as { code?: unknown })?.code === 'number'
          ? (error as { code: number }).code
          : error != null ? 1 : 0;
        resolve({ stdout, stderr, exitCode: resolvedExitCode ?? exitCodeFromError });
      },
    );
    child.on('close', (code) => {
      resolvedExitCode = code ?? 1;
    });
  });
}

// ─── computeCompletions: in-process unit tests (fast) ────────────────────────

describe('computeCompletions — top level', () => {
  it('emits all subcommands for no args', async () => {
    expect(await computeCompletions([])).toEqual([
      'create',
      'add',
      'dev',
      'completion',
      'help',
    ]);
  });

  it('emits all subcommands for a single empty token', async () => {
    expect(await computeCompletions([''])).toEqual([
      'create',
      'add',
      'dev',
      'completion',
      'help',
    ]);
  });

  it('filters by prefix "a"', async () => {
    expect(await computeCompletions(['a'])).toEqual(['add']);
  });

  it('filters by prefix "c"', async () => {
    expect(await computeCompletions(['c'])).toEqual(['create', 'completion']);
  });

  it('filters by prefix "h"', async () => {
    expect(await computeCompletions(['h'])).toEqual(['help']);
  });

  it('emits nothing for an unknown prefix', async () => {
    expect(await computeCompletions(['xyz'])).toEqual([]);
  });
});

describe('computeCompletions — completion <shell>', () => {
  it('emits bash, zsh at the shell position', async () => {
    expect(await computeCompletions(['completion', ''])).toEqual(['bash', 'zsh']);
  });

  it('filters by prefix "z"', async () => {
    expect(await computeCompletions(['completion', 'z'])).toEqual(['zsh']);
  });

  it('emits nothing past the shell argument', async () => {
    expect(await computeCompletions(['completion', 'zsh', ''])).toEqual([]);
  });
});

describe('computeCompletions — create', () => {
  it('emits all 16 flags for "--"', async () => {
    const result = await computeCompletions(['create', '--']);
    expect(result).toEqual([
      '--org',
      '--domain',
      '--website',
      '--website-domain',
      '--worker',
      '--durable-object',
      '--go',
      '--area',
      '--internal',
      '--mobile',
      '--d1',
      '--postgres',
      '--i18n',
      '--no-install',
      '--no-git',
      '--no-seed-wiki',
    ]);
  });

  it('filters by --o → --org', async () => {
    expect(await computeCompletions(['create', '--o'])).toEqual(['--org']);
  });

  it('filters by --no → --no-install, --no-git, --no-seed-wiki', async () => {
    expect(await computeCompletions(['create', '--no'])).toEqual([
      '--no-install',
      '--no-git',
      '--no-seed-wiki',
    ]);
  });

  it('emits nothing for the project-name positional (free text)', async () => {
    expect(await computeCompletions(['create', ''])).toEqual([]);
  });
});

describe('computeCompletions — add', () => {
  it('emits the 9 verbs at the verb position', async () => {
    const result = await computeCompletions(['add', '']);
    expect(result.sort()).toEqual(
      ['binding', 'database', 'durable-object', 'i18n', 'website', 'go', 'mobile', 'schema', 'worker'].sort(),
    );
  });

  it('filters "data" → database', async () => {
    expect(await computeCompletions(['add', 'data'])).toEqual(['database']);
  });

  it('emits d1, postgres for "add database"', async () => {
    expect(await computeCompletions(['add', 'database', ''])).toEqual([
      'd1',
      'postgres',
    ]);
  });

  it('emits nothing past the 3rd positional for "add database d1 <name>"', async () => {
    expect(await computeCompletions(['add', 'database', 'd1', ''])).toEqual([]);
  });

  it('emits nothing for component-name positional after "add website"', async () => {
    expect(await computeCompletions(['add', 'website', ''])).toEqual([]);
  });

  it('emits nothing past the 3rd positional for "add schema main <name>"', async () => {
    expect(await computeCompletions(['add', 'schema', 'main', ''])).toEqual([]);
  });

  it('emits nothing for unknown verbs', async () => {
    expect(await computeCompletions(['add', 'bogus', ''])).toEqual([]);
  });

  it('offers --type for add schema, at any position after the verb', async () => {
    expect(await computeCompletions(['add', 'schema', '--'])).toEqual(['--type']);
    expect(await computeCompletions(['add', 'schema', 'main', '--t'])).toEqual(['--type']);
    expect(await computeCompletions(['add', 'schema', 'main', 'ledger', '--'])).toEqual(['--type']);
  });

  it('offers no flag its verb was given, and each verb only its own', async () => {
    expect(await computeCompletions(['add', 'schema', '--type', 'd1', 'main', '--'])).toEqual([]);
    expect(await computeCompletions(['add', 'database', '--'])).toEqual([]);
    expect(await computeCompletions(['add', 'binding', 'svc', '--'])).toEqual([]);
    expect(await computeCompletions(['add', 'worker', 'api', '--'])).toEqual(['--area', '--internal', '--i18n']);
    expect(await computeCompletions(['add', 'worker', 'api', '--area', 'user', '--'])).toEqual(['--i18n']);
    expect(await computeCompletions(['add', 'go', 'svc', '--'])).toEqual(['--area', '--internal']);
    expect(await computeCompletions(['add', 'go', 'svc', '--internal', '--'])).toEqual([]);
    expect(await computeCompletions(['add', 'website', 'main', '--'])).toEqual(['--domain']);
    expect(await computeCompletions(['add', 'website', 'main', '--domain', 'app.example.com', '--'])).toEqual([]);
  });

  it('emits d1, postgres after add schema --type', async () => {
    expect(await computeCompletions(['add', 'schema', '--type', ''])).toEqual(['d1', 'postgres']);
    expect(await computeCompletions(['add', 'schema', 'main', 'ledger', '--type', 'p'])).toEqual(['postgres']);
    expect(await computeCompletions(['add', 'database', '--type', ''])).toEqual([]);
  });

  it('does not count --type and its value as positionals', async () => {
    const verbs = ['binding', 'database', 'durable-object', 'go', 'i18n', 'mobile', 'schema', 'website', 'worker'];
    expect((await computeCompletions(['add', '--type', 'd1', ''])).sort()).toEqual(verbs);
    expect((await computeCompletions(['add', '--type=d1', ''])).sort()).toEqual(verbs);
    // bash splits --type=d1 at the "=" into three words.
    expect((await computeCompletions(['add', '--type', '=', 'd1', ''])).sort()).toEqual(verbs);
  });

  it('takes --type before the verb, as the command does', async () => {
    expect(await computeCompletions(['add', '--'])).toEqual(['--type']);
    expect(await computeCompletions(['add', '--type', ''])).toEqual(['d1', 'postgres']);
    expect(await computeCompletions(['add', '--type', 'd1', 'schema', '--'])).toEqual([]);
    expect(await computeCompletions(['add', '--type', 'd1', 'database', '--'])).toEqual([]);
  });

  it('completes --type=<type>, and the value after bash splits it', async () => {
    expect(await computeCompletions(['add', 'schema', '--type='])).toEqual(['--type=d1', '--type=postgres']);
    expect(await computeCompletions(['add', 'schema', '--type=p'])).toEqual(['--type=postgres']);
    expect(await computeCompletions(['add', 'schema', '--type', '=', ''])).toEqual(['d1', 'postgres']);
    expect(await computeCompletions(['add', 'database', '--type='])).toEqual([]);
    expect(await computeCompletions(['add', 'schema', '--type=d1', 'main', '--'])).toEqual([]);
  });
});

describe('computeCompletions — dev', () => {
  it('emits the 2 dev subcommands', async () => {
    expect(await computeCompletions(['dev', ''])).toEqual([
      'use-local-deps',
      'use-published-deps',
    ]);
  });

  it('filters "use-l" → use-local-deps', async () => {
    expect(await computeCompletions(['dev', 'use-l'])).toEqual(['use-local-deps']);
  });

  it('emits use-local-deps flags for "--"', async () => {
    expect(await computeCompletions(['dev', 'use-local-deps', '--'])).toEqual([
      '--devkit-path',
      '--dry-run',
      '--force',
    ]);
  });

  it('emits --dry-run for use-published-deps', async () => {
    expect(
      await computeCompletions(['dev', 'use-published-deps', '--']),
    ).toEqual(['--dry-run']);
  });

  it('emits nothing for an unknown dev subcommand', async () => {
    expect(await computeCompletions(['dev', 'mystery', '--'])).toEqual([]);
  });
});

describe('computeCompletions — robustness', () => {
  it('returns [] for assorted garbage', async () => {
    expect(await computeCompletions(['@#$', '??', '!!'])).toEqual([]);
  });
});

// ─── Dynamic completion: add schema <TAB> reads .gco.spec.json ───────────────

describe('computeCompletions — add schema and add database (dynamic)', () => {
  let projectRoot: string;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    projectRoot = path.join(
      tmpdir(),
      `cga-complete-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await mkdir(projectRoot, { recursive: true });
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify({ name: 'test' }),
      'utf-8',
    );
    await writeFile(
      path.join(projectRoot, '.gco.spec.json'),
      JSON.stringify({
        org: 'test',
        domain: 'test.dev',
        components: [],
        databases: [
          { type: 'd1', name: 'analytics', path: 'edge/d1/analytics', schemas: ['public'] },
          { type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: ['public'] },
        ],
      }),
      'utf-8',
    );
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('emits the two seeded DB names when inside the project', async () => {
    process.chdir(projectRoot);
    const result = await computeCompletions(['add', 'schema', '']);
    expect(result.sort()).toEqual(['analytics', 'core']);
  });

  it('filters by prefix when inside the project', async () => {
    process.chdir(projectRoot);
    expect(await computeCompletions(['add', 'schema', 'an'])).toEqual([
      'analytics',
    ]);
  });

  it('omits postgres from "add database" when the project has its Postgres database', async () => {
    process.chdir(projectRoot);
    expect(await computeCompletions(['add', 'database', ''])).toEqual(['d1']);
  });

  it('falls back to both types, and no names, when the manifest holds two Postgres databases', async () => {
    const spec = JSON.parse(await readFile(path.join(projectRoot, '.gco.spec.json'), 'utf-8')) as {
      databases: unknown[];
    };
    spec.databases.push({ type: 'postgres', name: 'audit', path: 'server/postgres/audit', schemas: ['public'] });
    await writeFile(path.join(projectRoot, '.gco.spec.json'), JSON.stringify(spec), 'utf-8');
    process.chdir(projectRoot);
    // readManifest refuses it, as it refuses any manifest that does not read; `add` then names the hand fix.
    expect(await computeCompletions(['add', 'database', ''])).toEqual(['d1', 'postgres']);
    expect(await computeCompletions(['add', 'schema', ''])).toEqual([]);
  });

  it('emits the DB names after a leading --type <type>', async () => {
    process.chdir(projectRoot);
    const result = await computeCompletions(['add', 'schema', '--type', 'd1', '']);
    expect(result.sort()).toEqual(['analytics', 'core']);
  });

  it('lists a name a D1 and a Postgres database share once', async () => {
    await writeFile(
      path.join(projectRoot, '.gco.spec.json'),
      JSON.stringify({
        org: 'test',
        domain: 'test.dev',
        components: [],
        databases: [
          { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['public'] },
          { type: 'postgres', name: 'main', path: 'server/postgres/main', schemas: ['main'] },
          { type: 'd1', name: 'core', path: 'edge/d1/core', schemas: ['public'] },
        ],
      }),
      'utf-8',
    );
    process.chdir(projectRoot);
    const result = await computeCompletions(['add', 'schema', '']);
    expect(result.sort()).toEqual(['core', 'main']);
  });

  it('emits nothing when outside any gco project', async () => {
    const empty = path.join(
      tmpdir(),
      `cga-noproj-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await mkdir(empty, { recursive: true });
    try {
      process.chdir(empty);
      expect(await computeCompletions(['add', 'schema', ''])).toEqual([]);
    } finally {
      await rm(empty, { recursive: true, force: true });
    }
  });
});

// ─── Dynamic completion: add binding <component> <kind> <target> ─────────────

describe('computeCompletions — add binding and add i18n (dynamic)', () => {
  let projectRoot: string;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    projectRoot = path.join(tmpdir(), `cga-complete-binding-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(projectRoot, { recursive: true });
    await writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'test' }), 'utf-8');
    await writeFile(
      path.join(projectRoot, '.gco.spec.json'),
      JSON.stringify({
        org: 'test',
        domain: 'test.dev',
        components: [
          { name: 'api', type: 'worker', path: 'edge/workers/api', bindings: [] },
          { name: 'edge', type: 'worker', path: 'edge/workers/edge', i18n: true },
          { name: 'tenant', type: 'worker', path: 'edge/workers/tenant', role: 'durable-object', classes: ['Tenant'] },
          { name: 'svc', type: 'go', path: 'server/go/svc', databases: [] },
        ],
        databases: [
          { type: 'd1', name: 'main', path: 'edge/d1/main', schemas: ['main'] },
          { type: 'd1', name: 'audit', path: 'edge/d1/audit', schemas: ['audit'] },
          { type: 'postgres', name: 'core', path: 'server/postgres/core', schemas: ['public'] },
        ],
      }),
      'utf-8',
    );
    process.chdir(projectRoot);
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('offers the components a binding can go on', async () => {
    expect((await computeCompletions(['add', 'binding', ''])).sort()).toEqual(['api', 'edge', 'svc', 'tenant']);
  });

  it('offers add i18n every worker', async () => {
    expect(await computeCompletions(['add', 'i18n', ''])).toEqual(['api', 'edge', 'tenant']);
    expect(await computeCompletions(['add', 'i18n', 'api', ''])).toEqual([]);
  });

  it("offers a worker the binding kinds, then that kind's targets", async () => {
    expect(await computeCompletions(['add', 'binding', 'api', ''])).toEqual(['d1', 'durable-object', 'worker']);
    expect((await computeCompletions(['add', 'binding', 'api', 'd1', ''])).sort()).toEqual(['audit', 'main']);
  });

  it("offers a durable-object binding the hosts, then the host's classes; a worker binding the other HTTP workers", async () => {
    expect(await computeCompletions(['add', 'binding', 'api', 'durable-object', ''])).toEqual(['tenant']);
    expect(await computeCompletions(['add', 'binding', 'api', 'durable-object', 'tenant', ''])).toEqual(['Tenant']);
    expect(await computeCompletions(['add', 'binding', 'api', 'worker', ''])).toEqual(['edge']);
  });

  it('offers a Go service its Postgres database and nothing after it', async () => {
    expect(await computeCompletions(['add', 'binding', 'svc', ''])).toEqual(['core']);
    expect(await computeCompletions(['add', 'binding', 'svc', 'core', ''])).toEqual([]);
  });

  it('offers nothing for a component the manifest does not hold', async () => {
    expect(await computeCompletions(['add', 'binding', 'web', ''])).toEqual([]);
  });

  it('offers add durable-object the hosts alone, then --class until it is given', async () => {
    expect(await computeCompletions(['add', 'durable-object', ''])).toEqual(['tenant']);
    expect(await computeCompletions(['add', 'durable-object', 'tenant', ''])).toEqual([]);
    expect(await computeCompletions(['add', 'durable-object', 'tenant', '--'])).toEqual(['--class']);
    expect(await computeCompletions(['add', 'durable-object', 'tenant', '--class', ''])).toEqual([]);
    expect(await computeCompletions(['add', 'durable-object', 'tenant', '--class', 'Room', '--'])).toEqual([]);
  });
});

// ─── End-to-end: Commander wiring + completion <shell> stubs ────────────────

describe('__complete (CLI end-to-end)', () => {
  it('exits 0 and emits all subcommands at top level', async () => {
    const r = await runCli(['__complete', '']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n').sort()).toEqual([
      'add',
      'completion',
      'create',
      'dev',
      'help',
    ]);
  });

  it('passes through flag-shaped tokens without erroring', async () => {
    const r = await runCli(['__complete', 'create', '--o']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe('--org');
  });

  it('exits 0 with no args at all', async () => {
    const r = await runCli(['__complete']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('exits 0 on assorted garbage', async () => {
    const r = await runCli(['__complete', '@@@', '???']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe('');
  });

  // Argv interception (not Commander) is required so a bare trailing `--` —
  // which Commander would otherwise strip as the end-of-options marker —
  // survives through to computeCompletions. The bash/zsh stubs depend on it.
  it('preserves a bare trailing -- (create flag list)', async () => {
    const r = await runCli(['__complete', 'create', '--']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    const lines = r.stdout.trim().split('\n');
    expect(lines).toEqual([
      '--org',
      '--domain',
      '--website',
      '--website-domain',
      '--worker',
      '--durable-object',
      '--go',
      '--area',
      '--internal',
      '--mobile',
      '--d1',
      '--postgres',
      '--i18n',
      '--no-install',
      '--no-git',
      '--no-seed-wiki',
    ]);
  });

  it('preserves a bare trailing -- (dev use-local-deps flag list)', async () => {
    const r = await runCli(['__complete', 'dev', 'use-local-deps', '--']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim().split('\n').sort()).toEqual([
      '--devkit-path',
      '--dry-run',
      '--force',
    ]);
  });

  it('preserves a bare trailing -- (dev use-published-deps flag list)', async () => {
    const r = await runCli(['__complete', 'dev', 'use-published-deps', '--']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe('--dry-run');
  });
});

describe('__complete is hidden from --help', () => {
  it('does not appear in the program help output', async () => {
    const r = await runCli(['--help']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toContain('__complete');
  });
});

describe('completion <shell>', () => {
  it('emits a non-empty zsh stub mentioning _create_gco_app and compdef', async () => {
    const r = await runCli(['completion', 'zsh']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('_create_gco_app');
    expect(r.stdout).toContain('compdef');
    expect(r.stdout).toContain('__complete');
  });

  it('emits a non-empty bash stub mentioning _create_gco_app and complete -F', async () => {
    const r = await runCli(['completion', 'bash']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('_create_gco_app');
    expect(r.stdout).toContain('complete -F');
    expect(r.stdout).toContain('__complete');
  });

  it('exits non-zero for unsupported shells', async () => {
    const r = await runCli(['completion', 'fish']);
    expect(r.exitCode).not.toBe(0);
  });
});

// ─── Asset shipping: completion-scripts/ stubs are real on-disk files ───────

describe('completion-scripts assets', () => {
  it('ships bash.sh and zsh.sh next to the source', async () => {
    const dir = path.join(import.meta.dirname, 'completion-scripts');
    const bashStub = await stat(path.join(dir, 'bash.sh'));
    const zshStub = await stat(path.join(dir, 'zsh.sh'));
    expect(bashStub.isFile()).toBe(true);
    expect(zshStub.isFile()).toBe(true);

    const bashContent = await readFile(path.join(dir, 'bash.sh'), 'utf-8');
    expect(bashContent).toContain('_create_gco_app');

    const zshContent = await readFile(path.join(dir, 'zsh.sh'), 'utf-8');
    expect(zshContent).toContain('_create_gco_app');
  });
});
