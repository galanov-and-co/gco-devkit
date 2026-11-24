import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { registerCreate } from './create.js';
import { HELP_TEXT } from './help.js';

/** The long flags `create` registers: the source both the overview and the README must list. */
function createFlags(): string[] {
  const program = new Command();
  registerCreate(program);
  const create = program.commands.find((cmd) => cmd.name() === 'create');
  return (create?.options ?? []).map((option) => option.long).filter((flag): flag is string => Boolean(flag));
}

/** The README's `create` options table: the first cell of each row. */
function readmeCreateFlags(): string[] {
  const readme = readFileSync(path.join(import.meta.dirname, '..', '..', 'README.md'), 'utf8');
  const table = readme.slice(readme.indexOf('**Options**'), readme.indexOf('**Examples**'));
  return [...table.matchAll(/^\| `(--[a-z0-9-]+)/gm)].map((match) => match[1]!);
}

const ENTRYPOINT = path.join(import.meta.dirname, '..', 'index.ts');
const TSX_BIN = path.join(
  import.meta.dirname,
  '..',
  '..',
  'node_modules',
  '.bin',
  'tsx',
);

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve) => {
    let resolvedExitCode: number | null = null;
    const child = execFile(
      TSX_BIN,
      [ENTRYPOINT, ...args],
      { cwd: tmpdir(), timeout: 30_000 },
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

describe('help: add binding', () => {
  it('names the kind form for a worker and the two-argument form for a Go service', () => {
    expect(HELP_TEXT).toContain('add binding  <worker> d1 <db> | <go-service> <db>');
  });
});

describe('HELP_TEXT content', () => {
  it('documents every top-level command', () => {
    for (const cmd of ['create', 'add', 'dev', 'completion', 'help']) {
      expect(HELP_TEXT).toContain(cmd);
    }
  });

  // gco-devkit#227: a flag whose whole purpose is a discoverable refusal is useless on a
  // surface that does not list it. The list is what `create` registers, never a copy of it.
  it('documents every flag create registers', () => {
    const flags = createFlags();
    // Denominator: a lookup that found no command would pass vacuously.
    expect(flags).toEqual(expect.arrayContaining(['--org', '--max-tier', '--no-seed-wiki']));
    for (const flag of flags) {
      expect(HELP_TEXT, flag).toMatch(new RegExp(`^\\s+${flag}\\b`, 'm'));
    }
  });

  it('lists every flag create registers in the README options table', () => {
    expect(readmeCreateFlags().sort()).toEqual(createFlags().sort());
  });

  it('documents every add verb', () => {
    for (const verb of ['website', 'worker', 'go', 'database', 'schema']) {
      expect(HELP_TEXT).toContain(`add ${verb}`);
    }
  });

  it('documents dev subcommands and their flags', () => {
    expect(HELP_TEXT).toContain('dev use-local-deps');
    expect(HELP_TEXT).toContain('dev use-published-deps');
    expect(HELP_TEXT).toContain('--devkit-path');
    expect(HELP_TEXT).toContain('--dry-run');
    expect(HELP_TEXT).toContain('--force');
  });

  it('mentions both supported completion shells', () => {
    expect(HELP_TEXT).toContain('bash');
    expect(HELP_TEXT).toContain('zsh');
  });
});

describe('help command (CLI end-to-end)', () => {
  it('exits 0 and prints the comprehensive overview', async () => {
    const r = await runCli(['help']);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('USAGE');
    expect(r.stdout).toContain('COMMANDS');
    expect(r.stdout).toContain('EXAMPLES');
    expect(r.stdout).toContain('create-gco-app create');
    expect(r.stdout).toContain('add database <d1|postgres>');
    expect(r.stdout).toContain('completion <bash|zsh>');
  });

  it('is listed in --help output', async () => {
    const r = await runCli(['--help']);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('help');
  });
});
