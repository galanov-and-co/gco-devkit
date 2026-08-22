/**
 * The maturity-gate guard's three-way exit contract, exercised as a process.
 *
 * WHY A SUBPROCESS AND NOT AN IMPORT. `check-maturity-gate.mjs` is a script: its
 * whole body runs at module load and it reports through `process.exit`, which is
 * the point — `security-scanning.md` §1 requires "ran and found nothing" and
 * "could not run" to be distinguishable, and only an exit code carries that
 * distinction out of the process. Importing it to unit-test `stripInlineComment`
 * would test a copy of the function rather than the gate, and would need the
 * script restructured around a mode this repository does not otherwise want.
 * Spawning it against a fixture workspace grades the shipped artefact whole.
 *
 * The script resolves its workspace as `<script dir>/../pnpm-workspace.yaml`, so
 * each case gets a temp directory laid out the way a scaffolded project is.
 *
 * WHAT THE FOURTH ROW IS FOR. The bare branch of `stripInlineComment` used to
 * accept a value that ENDS on a quote, and the exclude-list caller then stripped
 * that quote and matched the permitted entry — so `- @galanov-and-co/*'` exited
 * 0 with `✓ maturity gate armed`, having read a line no workspace ever held.
 * That is precisely the shape the emitted catalog reader refuses
 * (`src/dependencies/catalog-expo-reader.test.ts`, "stray trailing quote on a
 * bare value"), and that test's comment claims this guard takes the same
 * fail-closed reading. This row is what makes the claim true rather than
 * aspirational.
 */
import { describe, expect, it } from 'vitest';

import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const SCRIPT = path.join(import.meta.dirname, 'check-maturity-gate.mjs');

/** The smallest workspace the guard grades: the two keys it reads, nothing else. */
const ARMED = ['minimumReleaseAge: 10080', 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'", ''].join(
  '\n',
);

interface GateRun {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Lay out `<tmp>/scripts/check-maturity-gate.mjs` + `<tmp>/pnpm-workspace.yaml` and run it. */
async function runGate(workspace: string): Promise<GateRun> {
  const root = await mkdtemp(path.join(tmpdir(), 'cga-maturity-'));
  await mkdir(path.join(root, 'scripts'));
  await copyFile(SCRIPT, path.join(root, 'scripts', 'check-maturity-gate.mjs'));
  await writeFile(path.join(root, 'pnpm-workspace.yaml'), workspace, 'utf-8');
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [path.join(root, 'scripts', 'check-maturity-gate.mjs')],
      { timeout: 30_000 },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { exitCode: e.code ?? -1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' };
  }
}

describe('the maturity-gate guard grades what it claims to', () => {
  it('exits 0 on the shipped policy, naming what it read', async () => {
    const run = await runGate(ARMED);
    expect(run.exitCode, run.stderr).toBe(0);
    // §1 positive evidence: exit 0 alone cannot tell "graded one entry" from
    // "found no entries and said nothing".
    expect(run.stdout).toContain('maturity gate armed at 10080 min');
    expect(run.stdout).toContain('exactly 1 permitted entry: @galanov-and-co/*');
  });

  it('exits 1 — a FINDING — on an exemption beyond the first-party scope', async () => {
    const run = await runGate(ARMED.replace("  - '@galanov-and-co/*'\n", "  - '@galanov-and-co/*'\n  - '@expo/*'\n"));
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain('@expo/*');
  });

  it('exits 1 on a cooldown below the portfolio floor', async () => {
    const run = await runGate(ARMED.replace('10080', '4320'));
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain('the floor is 10080 min');
  });

  it('exits 2 — DID NOT RUN — on a bare entry carrying a stray quote', async () => {
    // The regression this row exists for. Before the bare branch refused to end
    // on a quote, this exited 0 and printed the armed banner.
    const run = await runGate(ARMED.replace("  - '@galanov-and-co/*'", "  - @galanov-and-co/*'"));
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('unreadable entry in minimumReleaseAgeExclude');
  });

  it('exits 2 on an unterminated quote', async () => {
    const run = await runGate(ARMED.replace("  - '@galanov-and-co/*'", "  - '@galanov-and-co/*"));
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('unreadable entry in minimumReleaseAgeExclude');
  });

  it('reads a well-formed trailing comment rather than reporting it as a violation', async () => {
    // The other direction, and the reason `stripInlineComment` exists at all: an
    // un-stripped comment rides into the value and a correct file is reported as
    // a security violation.
    const run = await runGate(
      ARMED.replace("  - '@galanov-and-co/*'", "  - '@galanov-and-co/*'  # first-party"),
    );
    expect(run.exitCode, run.stderr).toBe(0);
    expect(run.stdout).toContain('exactly 1 permitted entry: @galanov-and-co/*');
  });

  it('exits 2 when the exclude block continues past a column-0 comment', async () => {
    const run = await runGate(
      `${ARMED}# banner at column 0\n  - '@galanov-and-co/*'\n`,
    );
    expect(run.exitCode, `stdout: ${run.stdout}`).toBe(2);
    expect(run.stderr).toContain('continues after a comment at column 0');
  });
});
