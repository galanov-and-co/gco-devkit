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

/**
 * The expected classification, written out INDEPENDENTLY of `GATES` — the shape
 * `GUARDED_STEPS` and `REGISTERED_IMPLEMENTATIONS` already use in this
 * repository, and for the same reason.
 *
 * **Deriving these from `GATES` made every assertion below read the constant a
 * mis-classification would mutate.** Proven: flipping `i18n:pseudo:check` to
 * `needsPseudoLocale: false` left this file green while the report printed
 * `[ARMED] i18n:pseudo:check — runs on every project…` on a project declaring
 * none — a false statement about a gate that no-ops. Two independent statements
 * of the same fact are what make that mutation fail.
 *
 * A `why` per entry is type-required: a classification nobody had to justify is
 * how the wrong one gets copied into a new row.
 */
const EXPECTED_CLASSIFICATION: Readonly<
  Record<
    string,
    { readonly declarationGated: boolean; readonly builtHtml: boolean; readonly why: string }
  >
> = {
  'i18n:pseudo:check': {
    declarationGated: true,
    builtHtml: false,
    why: 'it regenerates the pseudo catalog and compares bytes; with no pseudo-locale there is no catalog to generate, and `planFor` no-ops it by name',
  },
  'i18n:leak-sweep': {
    declarationGated: true,
    builtHtml: true,
    why: 'it looks for a TAG in built documents; with no tag declared there is nothing that could leak, and it reads `dist/`, which SSR leaves empty',
  },
  'i18n:string-coverage': {
    declarationGated: true,
    builtHtml: true,
    why: 'it grades the provenance brackets on a PSEUDO page; with none there is no such page, and it reads `dist/`, which SSR leaves empty',
  },
  'pseudo-negotiation.unit.test.ts': {
    declarationGated: false,
    builtHtml: false,
    why: 'checked against the file, not inferred from its name: its negatives ("an `en-XA` header does not resolve") are real on a project declaring none, and its two-views assertion is written as an IMPLICATION that holds in both states',
  },
  'layout-inflation.vrt.test.ts': {
    declarationGated: false,
    builtHtml: false,
    why: 'it lengthens every rendered text node at test time and needs no locale, no catalog and no pseudo route — the population it was written for is projects that declare none',
  },
  'pseudo-transform.unit.test.ts': {
    declarationGated: false,
    builtHtml: false,
    why: 'it grades the GENERATOR — accents, padding, placeholder preservation — which is a property of the transform, not of any project declaration',
  },
};

/** The gates that no-op when no pseudo-locale is declared. */
const DECLARATION_GATED = Object.entries(EXPECTED_CLASSIFICATION)
  .filter(([, spec]) => spec.declarationGated)
  .map(([id]) => id);
/** The gates that grade a project whatever it declares. */
const LOCALE_INDEPENDENT = Object.entries(EXPECTED_CLASSIFICATION)
  .filter(([, spec]) => !spec.declarationGated)
  .map(([id]) => id);

/**
 * Read `<dir>/<base>` or `<dir>/<base>.eta`, whichever exists.
 *
 * THIS FILE RUNS IN TWO TREES and the spellings differ: in the devkit template a
 * rendered file is `<name>.eta` and the manifest is `package.json.eta`; in a
 * generated project both have lost the suffix. An assertion pinned to the
 * template's spelling passes devkit's own gates and then fails `test:unit` in
 * every scaffolded project — a defect devkit structurally cannot see.
 */
async function readEitherFrom(dir: string, base: string): Promise<string | undefined> {
  for (const candidate of [base, `${base}.eta`]) {
    const found = await readFile(path.join(dir, candidate), 'utf-8').catch(() => undefined);
    if (found !== undefined) return found;
  }
  return undefined;
}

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

  it('classifies every gate exactly as the independent table says', () => {
    // The arity, both ways: a gate added to `GATES` and not classified here is
    // unpoliced, and a classification for a gate that no longer exists is a
    // stale mirror. Then the two flags, per gate, against the table rather than
    // against the registry that would move with a mis-classification.
    expect(Object.keys(EXPECTED_CLASSIFICATION).sort()).toEqual(GATES.map((g) => g.id).sort());

    for (const gate of GATES) {
      const spec = EXPECTED_CLASSIFICATION[gate.id]!;
      expect(gate.needsPseudoLocale, `${gate.id}: ${spec.why}`).toBe(spec.declarationGated);
      expect(gate.needsBuiltHtml, `${gate.id} reads dist/? ${spec.why}`).toBe(spec.builtHtml);
      expect(spec.why.length, `${gate.id} has no justification`).toBeGreaterThan(0);
    }
  });

  /**
   * The BEHAVIOURAL half, for the script-backed gates: a gate is
   * declaration-gated exactly when the CLI its `package.json` script hands over
   * to READS THE MANIFEST — which, in this directory, means importing from
   * `./pseudo-catalog.ts`, the one module that finds and parses
   * `.gco.spec.json`. Derived from each CLI's own source and from the component's
   * own manifest, so it fails in BOTH directions: a gate wrongly marked
   * declaration-gated, and one wrongly marked independent.
   *
   * **Its bound, stated rather than left to be discovered:** every script gate
   * today reads the manifest, so the derived set currently equals the whole
   * script set. The rule is not vacuous — a mis-classification changes the
   * REGISTRY side and the two stop matching, which is exactly the mutation this
   * exists for — but it does not yet discriminate between two live script gates,
   * and it will only start to when a script gate arrives that reads no manifest.
   *
   * The three file-backed gates have no CLI to read; the table above and its
   * `why` are their only guard, which is why each carries one.
   */
  it('agrees with which CLIs actually read the manifest', async () => {
    const componentRoot = path.resolve(import.meta.dirname, '../..');
    const manifest = await readEitherFrom(componentRoot, 'package.json');
    expect(manifest, 'no package.json(.eta) to resolve script bodies from').toBeDefined();

    const scriptGates = GATES.filter((gate) => gate.requires.kind === 'script');
    const consults: string[] = [];

    for (const gate of scriptGates) {
      // The script's own body names its CLI — no guessing from the gate id.
      const body = new RegExp(
        `"${gate.requires.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*"([^"]+)"`,
      ).exec(manifest!)?.[1];
      expect(body, `${gate.id}: no script body in package.json`).toBeDefined();

      const cliPath = /(scripts\/[\w./-]+\.ts)/.exec(body!)?.[1];
      expect(cliPath, `${gate.id}: script body names no CLI file: ${body}`).toBeDefined();

      const source = await readFile(path.join(componentRoot, cliPath!), 'utf-8');
      // A plain substring, not a regex: `@typescript-eslint/prefer-includes`
      // rejects a literal-only pattern, and that rule runs in the GENERATED
      // project, where this file also ships.
      if (source.includes(`from './pseudo-catalog.ts'`)) consults.push(gate.id);
    }

    // Denominators: the resolution found script gates and read real sources.
    expect(scriptGates.length).toBeGreaterThan(0);
    expect(consults.length).toBeGreaterThan(0);
    expect(
      consults.sort(),
      'a script gate reads the manifest but is not marked declaration-gated, or the reverse',
    ).toEqual(
      scriptGates
        .filter((gate) => gate.needsPseudoLocale)
        .map((gate) => gate.id)
        .sort(),
    );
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
    const packageJson = await readEitherFrom(componentRoot, 'package.json');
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
        await readEitherFrom(componentRoot, gate.requires.name),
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
