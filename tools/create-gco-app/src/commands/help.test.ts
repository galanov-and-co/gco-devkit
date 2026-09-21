import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELP_TEXT } from './help.js';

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

describe('HELP_TEXT content', () => {
  it('documents every top-level command', () => {
    for (const cmd of ['create', 'add', 'dev', 'completion', 'help']) {
      expect(HELP_TEXT).toContain(cmd);
    }
  });

  it('documents every create flag', () => {
    const flags = [
      '--org',
      '--domain',
      '--frontend',
      '--worker',
      '--go',
      '--d1',
      '--postgres',
      '--no-install',
      '--no-git',
      // gco-devkit#227 — a flag whose whole purpose is a discoverable refusal
      // is useless on a surface that does not list it.
      '--no-seed-wiki',
    ];
    for (const flag of flags) {
      expect(HELP_TEXT).toContain(flag);
    }
  });

  it('documents every add verb', () => {
    for (const verb of ['frontend', 'worker', 'go', 'database', 'schema']) {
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
