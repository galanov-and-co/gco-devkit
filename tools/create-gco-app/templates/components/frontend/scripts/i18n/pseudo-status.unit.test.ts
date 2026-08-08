/**
 * The gate status report — the verdicts, then the CLI's exit code.
 *
 * The verdicts are the interesting half and they are pure, so they are driven
 * from constructed inputs rather than from a project. The CLI half exists for
 * one reason: deleting `process.exitCode = 1` leaves a report that prints
 * "DISARMED" and exits 0 forever, with every other gate in the repository green.
 * A report that cannot fail is not a defence, so the exit code is spawned rather
 * than reasoned about — the same defect this repository has already shipped once
 * in the drift check and once in the string-coverage sweep.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';

import { BLIND_SPOTS, GATES, formatReport, statusFor } from './pseudo-status.ts';
import type { StatusInput } from './pseudo-status.ts';

/** Everything a fully wired, pseudo-declaring, static frontend looks like. */
function wired(overrides: Partial<StatusInput> = {}): StatusInput {
  return {
    declaration: { defaultLocale: 'en', locales: ['en', 'en-XA'] },
    mode: 'static',
    scripts: GATES.filter((g) => g.requires.kind === 'script').map((g) => g.requires.name),
    files: GATES.filter((g) => g.requires.kind === 'file').map((g) => g.requires.name),
    ...overrides,
  };
}

/** The gates that no-op when no pseudo-locale is declared. */
const DECLARATION_GATED = GATES.filter((g) => g.needsPseudoLocale).map((g) => g.id);
/** The gates that grade a project whatever it declares. */
const LOCALE_INDEPENDENT = GATES.filter((g) => !g.needsPseudoLocale).map((g) => g.id);

function stateOf(input: StatusInput, id: string): string {
  return statusFor(input).gates.find((gate) => gate.id === id)!.state;
}

describe('the registry', () => {
  it('is not empty, and every gate appears in the report exactly once', () => {
    // Denominator: over an empty registry the report is "all armed" by vacuity
    // and exits 0 having graded nothing.
    expect(GATES.length).toBeGreaterThan(0);

    const ids = statusFor(wired()).gates.map((gate) => gate.id);
    expect(ids).toEqual(GATES.map((gate) => gate.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('carries gates on BOTH sides of the declaration', () => {
    // The asymmetry is load-bearing: a registry where every gate needed the
    // pseudo-locale would make "inapplicable" and "no pseudo-locale" the same
    // statement, and the locale-independent gates would have nowhere to be
    // reported. Both partitions must be non-empty or the tests below are vacuous.
    expect(DECLARATION_GATED.length).toBeGreaterThan(0);
    expect(LOCALE_INDEPENDENT.length).toBeGreaterThan(0);
  });

  it('points only at things this component ships', async () => {
    // A registry entry that named a file nobody emits would report `disarmed`
    // on every project forever — the report's own failure mode.
    //
    // THIS FILE RUNS IN TWO TREES and the paths differ between them: in the
    // devkit template a rendered file is `<name>.eta` and the manifest is
    // `package.json.eta`; in a generated project both have lost the suffix. Read
    // whichever exists — an assertion pinned to the template's spelling passes
    // devkit's own gates and then fails `test:unit` in every scaffolded project,
    // which is a defect devkit structurally cannot see.
    const componentRoot = path.resolve(import.meta.dirname, '../..');

    async function readEither(base: string): Promise<string | undefined> {
      for (const candidate of [base, `${base}.eta`]) {
        const found = await readFile(candidate, 'utf-8').catch(() => undefined);
        if (found !== undefined) return found;
      }
      return undefined;
    }

    const packageJson = await readEither(path.join(componentRoot, 'package.json'));
    // Denominator: an unreadable manifest would make every script row below
    // vacuous rather than failing.
    expect(packageJson, `no package.json(.eta) at ${componentRoot}`).toBeDefined();

    for (const gate of GATES) {
      if (gate.requires.kind === 'script') {
        expect(packageJson, `no \`${gate.requires.name}\` script in this component`).toContain(
          `"${gate.requires.name}":`,
        );
        continue;
      }
      expect(
        await readEither(path.join(componentRoot, gate.requires.name)),
        `neither ${gate.requires.name} nor its .eta exists`,
      ).toBeDefined();
    }
  });
});

describe('a default scaffold — pseudo-locale declared, static, fully wired', () => {
  it('reports every gate armed and nothing disarmed', () => {
    const report = statusFor(wired());
    expect(report.pseudoLocale).toBe('en-XA');
    expect(report.status).toBe('armed');
    expect(report.disarmed).toEqual([]);
    expect(report.gates.every((gate) => gate.state === 'armed')).toBe(true);
  });

  it('gives every gate a reason, on every state', () => {
    for (const gate of statusFor(wired()).gates) {
      expect(gate.reason.length, `${gate.id} has no reason`).toBeGreaterThan(0);
      expect(gate.catches.length, `${gate.id} does not say what it catches`).toBeGreaterThan(0);
    }
  });
});

describe('a project declaring no pseudo-locale', () => {
  const input = wired({ declaration: { defaultLocale: 'en', locales: ['en'] } });

  it('reports the declaration-gated gates INAPPLICABLE, naming the declaration', () => {
    const report = statusFor(input);
    expect(report.pseudoLocale).toBeNull();
    for (const id of DECLARATION_GATED) {
      const gate = report.gates.find((g) => g.id === id)!;
      expect(gate.state, id).toBe('inapplicable');
      expect(gate.reason).toContain('declares no pseudo-locale');
    }
  });

  it('keeps the locale-independent gates ARMED', () => {
    // 5.8's rule, asserted rather than asserted-about: the layout assertion and
    // the transform property tests are not behind the declaration, so a project
    // that declares nothing is still graded by them.
    for (const id of LOCALE_INDEPENDENT) {
      expect(stateOf(input, id), id).toBe('armed');
    }
  });

  it('exits armed — a project is not failed for a locale it never asked for', () => {
    expect(statusFor(input).status).toBe('armed');
  });

  it('still reports DISARMED when a locale-independent gate is deleted', () => {
    // The other half of the asymmetry. Deleting the layout spec is a real loss
    // on a project with no pseudo-locale, and the report must say so.
    const missing = statusFor({
      ...input,
      files: input.files.filter((file) => !file.endsWith('layout-inflation.vrt.test.ts')),
    });
    expect(missing.status).toBe('disarmed');
    expect(missing.disarmed.map((gate) => gate.id)).toEqual(['layout-inflation.vrt.test.ts']);
  });
});

describe('SSR mode', () => {
  const input = wired({ mode: 'ssr' });

  it('reports the two dist-reading sweeps INAPPLICABLE, naming the mode', () => {
    for (const id of ['i18n:leak-sweep', 'i18n:string-coverage']) {
      const gate = statusFor(input).gates.find((g) => g.id === id)!;
      expect(gate.state, id).toBe('inapplicable');
      expect(gate.reason).toContain('SSR mode');
    }
  });

  it('leaves the gates that read no build artifact armed', () => {
    // A mode skip that disarmed everything would be indistinguishable from a
    // broken report.
    expect(stateOf(input, 'i18n:pseudo:check')).toBe('armed');
    expect(stateOf(input, 'pseudo-negotiation.unit.test.ts')).toBe('armed');
    expect(statusFor(input).status).toBe('armed');
  });
});

describe('a gate that applies and is gone', () => {
  it.each(DECLARATION_GATED.filter((id) => id.startsWith('i18n:')))(
    'reports %s disarmed when its script is removed',
    (id) => {
      const base = wired();
      const report = statusFor({ ...base, scripts: base.scripts.filter((s) => s !== id) });
      expect(report.status).toBe('disarmed');
      expect(report.disarmed.map((gate) => gate.id)).toEqual([id]);
      expect(report.disarmed[0]!.reason).toContain('missing from this component');
    },
  );

  it('names every disarmed gate and the remedy in the formatted report', () => {
    const base = wired();
    const report = statusFor({
      ...base,
      scripts: base.scripts.filter((s) => s !== 'i18n:leak-sweep'),
    });
    const text = formatReport(report);

    expect(text).toContain('[DISARMED] i18n:leak-sweep');
    expect(text).toContain('1 DISARMED');
    expect(text).toContain('.gco.spec.json');
    // The blind spots ship with every report, or a reader takes it for more
    // than it is.
    for (const spot of BLIND_SPOTS) expect(text).toContain(spot);
  });
});

// ─── The CLI ─────────────────────────────────────────────────────────────────

/**
 * Spawned with `process.execPath` and no loader — Node strips TypeScript
 * natively at the version this project targets — following
 * `pseudo-catalog.unit.test.ts`. Everything below is unreachable from the module.
 */
const CLI = path.resolve(import.meta.dirname, 'pseudo-status-cli.ts');

const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A frontend component just complete enough for the CLI to answer about it. */
async function makeProject(options: {
  locales: string[];
  scripts?: Record<string, string>;
  files?: string[];
  mode?: 'static' | 'ssr';
}): Promise<string> {
  const projectDir = await mkdtemp(path.join(tmpdir(), 'gco-status-'));
  created.push(projectDir);
  const componentDir = path.join(projectDir, 'frontend', 'main');
  await mkdir(componentDir, { recursive: true });

  await writeFile(
    path.join(projectDir, '.gco.spec.json'),
    JSON.stringify({ i18n: { defaultLocale: 'en', locales: options.locales } }, null, 2),
    'utf-8',
  );

  const scripts =
    options.scripts ??
    Object.fromEntries(
      GATES.filter((g) => g.requires.kind === 'script').map((g) => [g.requires.name, 'tsx x.ts']),
    );
  await writeFile(
    path.join(componentDir, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts }, null, 2),
    'utf-8',
  );

  await mkdir(path.join(componentDir, 'src/config/modes'), { recursive: true });
  await writeFile(
    path.join(componentDir, 'src/config/frontend-mode.ts'),
    options.mode === 'ssr'
      ? "export * from './modes/ssr-workers.ts';\n"
      : "export * from './modes/static.ts';\n",
    'utf-8',
  );

  const files =
    options.files ?? GATES.filter((g) => g.requires.kind === 'file').map((g) => g.requires.name);
  for (const relative of files) {
    const target = path.join(componentDir, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, '// fixture\n', 'utf-8');
  }

  return componentDir;
}

function runCli(componentDir: string): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [CLI], { cwd: componentDir, encoding: 'utf-8' });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

describe('pseudo-status-cli — the exit code', () => {
  it('exits 0 and reports on STDOUT when every applicable gate is armed', async () => {
    const result = runCli(await makeProject({ locales: ['en', 'en-XA'] }));

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('i18n:pseudo:status:');
    expect(result.stdout).toContain('0 DISARMED');
    expect(result.stderr).toBe('');
  });

  it('exits 1 on STDERR when an applicable gate is missing', async () => {
    const componentDir = await makeProject({
      locales: ['en', 'en-XA'],
      scripts: { 'i18n:pseudo:check': 'tsx x.ts', 'i18n:string-coverage': 'tsx x.ts' },
    });

    const result = runCli(componentDir);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('[DISARMED] i18n:leak-sweep');
    // A failure on stdout is a failure a log reader scrolls past.
    expect(result.stdout).toBe('');
  });

  it('exits 0 on a project declaring no pseudo-locale, saying why', async () => {
    const result = runCli(await makeProject({ locales: ['en'] }));

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('no pseudo-locale declared');
    expect(result.stdout).toContain('[INAPPLICABLE] i18n:leak-sweep');
  });

  it('exits 2 — not 1 — when it cannot answer at all', async () => {
    // "Unable to answer" and "disarmed" must not share an exit code: one is a
    // broken checkout, the other is a finding.
    const orphan = await mkdtemp(path.join(tmpdir(), 'gco-status-orphan-'));
    created.push(orphan);

    const result = runCli(orphan);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('.gco.spec.json');
  });
});
