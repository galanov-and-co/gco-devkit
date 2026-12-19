/**
 * run — root-level checks.
 *
 * Covers the check rows that run at the SCAFFOLD ROOT for every scenario that
 * carries the relevant component shape:
 *
 *  - the maturity gate    — pnpm applies the shipped window and exemption list.
 *  - `release-deps`        — writes every released node package's `release-deps.txt`
 *                             (as `create` does), each a non-empty closure, and
 *                             `--check` then passes, counting each package.
 *                             Negative: a missing pin, named, with the fix command.
 *  - `deps:overrides:check` — runs, and NAMES `pnpm-workspace.yaml` as the source
 *                             it read; never exit 2; the overrides half of the
 *                             fresh multi-stack scaffold holds exactly the
 *                             template's own floors, each decidable one graded
 *                             NEEDED and each parent-scoped one SKIPPED (a
 *                             root-only scaffold carries none).
 *                             Negative: an override in `pnpm-workspace.yaml`
 *                             that reaches nothing, asserted at EXIT 1 with its
 *                             verdict pinned.
 *  - `scan:semgrep`         — scans; resolved scan-paths non-empty and
 *                             include the four pinned generated dirs, so the
 *                             positive runs below the `openapi:codegen:check`
 *                             positive (the suite's one semgrep run over the
 *                             project; run-ci-execution skips its step).
 *                             Negative: inject `eval(userInput)` (ERROR pattern).
 *  - `scan:osv`             — scans, and its LICENCE half is gated three-phase.
 *                             positive asserts licence resolution ran AND the
 *                             unmutated scaffold has ZERO licence violations;
 *                             negative injects a copyleft package into the
 *                             lockfile and asserts the gate fires on it. The
 *                             VULNERABILITY half stays positive+no-op only —
 *                             it is bound to the live CVE DB, so any pinned
 *                             negative fixture decays.
 *                             The LEDGER half runs the `ledger-firing` action's
 *                             own bodies on the scan's log, with the region the
 *                             scaffold's rendered workflow passes: a fresh
 *                             ledger passes with its notice, and `all` would
 *                             fail it. Negative: a stale hand-authored entry,
 *                             asserted at EXIT 1 with the whole report.
 *  - `scan:secrets:history` — scans the committed graph; >0 commits scanned.
 *                             Negative: a randomised `ghp_` credential COMMITTED
 *                             into the scaffold's history; a fal key and an
 *                             `Authorization: Key` header beside clean controls
 *                             (the scaffold's custom rules); a credential only a
 *                             merge commit adds (the merge pass).
 *  - `gco-doctor`           — the placeholder LIFECYCLE: a fresh scaffold ERRORS
 *                             (un-replaced `__PLACEHOLDER__`s); after the
 *                             placeholders are replaced it PASSES.
 *                             gco-doctor's "negative" IS this lifecycle.
 *  - `openapi:codegen:check` (root) — generated artifacts non-empty.
 *                             Negative: edit a generated consumer artifact.
 *  - `openapi:manifest:check` — runs, and its summary covers every HTTP worker and Go service the scaffold holds.
 *
 * THREE STAGES: generate+install; positive + no-op
 * proof; negative mutation on a FRESH COPY (`withMutatedCopy`).
 *
 * CAPABILITY GATING: run needs Node/pnpm + Docker (semgrep/osv run in
 * pinned Docker images) + Go (openapi-codegen self-codegen drives `make`).
 * A missing capability ⇒ a VISIBLE skip with reason.
 *
 * COST: one install for the chosen scenario; semgrep/osv pull pinned Docker
 * images. This is a slow nightly file by design.
 */

import { appendFile, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  countGitleaksCommitsScanned,
  describeLicenseOutcome,
  initGitHistory,
  licenseResolutionRan,
  goDir,
  loadSharedScaffolds,
  manifestCoverageSummary,
  mutations,
  negativeCheck,
  overridesSectionVerdicts,
  parseLicenseViolations,
  requireTier,
  runCommand,
  SCAFFOLD_COPY_ALLOWANCE_MS,
  Tier,
  withMutatedCopy,
  withoutCommandEcho,
  workerDir,
  goEnv,
  installGoTools,
  type GeneratedScaffold,
  osvScan,
  SECRET_HISTORY_NEGATIVE,
  WITHOUT_NODE_MODULES,
} from '../harness/index.js';
import { prepareLedgerFiring, type LedgerFiring } from '../harness/ledger-firing.js';
import { pseudoFill } from '../harness/pseudo-fill.js';
import {
  DEPENDENCY_OVERRIDES,
  type DependencyOverride,
  overridesFor,
} from '../../src/dependencies/sources.js';
import { readManifest } from '../../src/manifest/read.js';
import { isHttpWorker } from '../../src/engine/template.js';
import { EXACT } from '../../../../.github/actions/release-age-exceptions/release-age-exceptions.mjs';
import type { ScenarioComponent } from '../scenarios.js';

const gate = requireTier(Tier.Run);

/**
 * The template's ESLint minimatch floor (gco-devkit#1172), read from the source
 * that renders it rather than restated. Every scaffold shape with a component or
 * a database emits it, so its presence is what proves the rows below read the
 * emitted floors at all.
 */
const TEMPLATE_OVERRIDE = DEPENDENCY_OVERRIDES.find((o) => o.selector === 'eslint@10>minimatch')!;

/**
 * A floor the checker can decide: a bare or `name@range` key, which it grades
 * NEEDED, STALE or NOT USED from the lockfile. The parent-scoped floors
 * (gco-devkit#1172) it grades `SKIPPED — undecidable`.
 */
function isDecidable(o: DependencyOverride): boolean {
  return !o.selector.includes('>');
}

/**
 * The floors `create` emitted for this project, from the rule it applied
 * (`overridesFor`) and the shape its manifest records, in emission order. The
 * manifest is read by the scaffolder's own reader: `.gco.spec.json` is flat on
 * disk, and only `readManifest` nests it under `spec`.
 *
 * The manifest must record exactly the components and databases the scenario
 * scaffolded. `readManifest` defaults an absent key to `[]`, and ESLint's
 * floors still apply to the databases alone, so a manifest that lost its
 * components would pass the floor check below while the rows graded a smaller
 * set (no mobile floors) without a failure.
 */
async function emittedOverrides(scaffold: GeneratedScaffold): Promise<DependencyOverride[]> {
  const { spec } = await readManifest(scaffold.projectDir);
  const shape = (entries: readonly { type: string; name: string }[]): string[] =>
    entries.map((e) => `${e.type}:${e.name}`).sort();
  expect(
    { components: shape(spec.components), databases: shape(spec.databases) },
    `.gco.spec.json does not record the ${scaffold.scenario.slug} shape, so the floors ` +
      `derived from it are not the ones create emitted for this scaffold`,
  ).toEqual({
    components: shape(scaffold.scenario.components),
    databases: shape(scaffold.scenario.databases),
  });
  const emitted = overridesFor(spec.components, spec.databases);
  expect(emitted.map((o) => o.selector)).toContain(TEMPLATE_OVERRIDE.selector);
  return emitted;
}

/**
 * Indexes of the parent-scoped floors' heading lines in an overrides section;
 * each must be present and graded `SKIPPED — undecidable`, never a removable
 * verdict that the weekly `--apply` would act on.
 */
function scopedOverridesAt(
  section: readonly string[],
  emitted: readonly DependencyOverride[],
  output: string,
): number[] {
  return emitted
    .filter((o) => !isDecidable(o))
    .map((o) => {
      const index = section.indexOf(overrideLine(o));
      expect(
        index,
        `the template's ${o.selector} override was not graded:\n${output.slice(-2000)}`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        section[index + 1] ?? '',
        `the parent-scoped ${o.selector} override got a decidable verdict:\n${output.slice(-2000)}`,
      ).toMatch(/^SKIPPED — undecidable from the lockfile/);
      return index;
    });
}

/** How `check-stale-overrides` heads the entry: `<key> (<specifier>)`. */
function overrideLine(o: DependencyOverride): string {
  return `${o.selector} (${o.floor})`;
}

/**
 * Indexes of the decidable floors' heading lines in an overrides section; each
 * must be present. The verdict is on the line after it.
 */
function decidableOverridesAt(
  section: readonly string[],
  emitted: readonly DependencyOverride[],
  output: string,
): number[] {
  return emitted.filter(isDecidable).map((o) => {
    const index = section.indexOf(overrideLine(o));
    expect(
      index,
      `the template's ${o.selector} override was not graded under \`pnpm-workspace.yaml → ` +
        `overrides\`:\n${output.slice(-2000)}`,
    ).toBeGreaterThanOrEqual(0);
    return index;
  });
}

/**
 * An entry the template keeps at the catalog's release: no floor, so the checker skips it. `create.integration.test.ts`
 * pins which ones a project carries.
 */
function isCatalogEntry(line: string): boolean {
  return line.endsWith(' (catalog:)');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Asserts the checker graded a decidable floor NEEDED, citing only versions
 * inside the key range and below the floor: STALE, NOT USED, or the SKIPPED
 * "held down" that the #515 guard reports once nothing below the floor is left
 * all mean the floor has done its job and must be retired.
 */
function expectNeeded(o: DependencyOverride, verdictLine: string): void {
  const at = o.selector.lastIndexOf('@');
  // A bare `name` or `@scope/name` key has no range to parse (`at` is -1 or 0):
  // this helper reads `name@range` keys only, so such a floor needs its own reasoning.
  expect(
    at > 0 && at < o.selector.length - 1,
    `the ${o.selector} floor is not a \`name@range\` key, which is the only decidable ` +
      `shape this row parses — extend expectNeeded for it`,
  ).toBe(true);
  const name = o.selector.slice(0, at);
  const range = o.selector.slice(at + 1);
  const min = o.floor.replace(/^\^/, '');
  const verdict = verdictLine.split(' — ')[0];
  expect(
    verdict,
    `the ${o.selector} override is no longer NEEDED (verdict: ${verdict}) — retire the ` +
      `${o.selector} entry in src/dependencies/sources.ts once its RETIRE condition ` +
      `holds:\n${verdictLine}`,
  ).toBe('NEEDED');
  // The checker's NEEDED detail for a `name@range` key, whole-line: the
  // versions inside the key range below the floor, then every resolution.
  const needed = new RegExp(
    `^NEEDED — without the override ${escapeRegExp(name)} resolves (.+) ` +
      `inside the key range ${escapeRegExp(range)} < ${escapeRegExp(min)} \\(all: .+\\)$`,
  ).exec(verdictLine);
  expect(
    needed,
    `the NEEDED line is not in the shape this row parses:\n${verdictLine}`,
  ).not.toBeNull();
  const below = needed![1]!.split(', ');
  // `''.split(', ')` is `['']`, so a length check can never fail; every cited
  // version must be a non-empty string.
  expect(below.every(Boolean), `the NEEDED line cited an empty version:\n${verdictLine}`).toBe(
    true,
  );
  expect(
    below.filter((version) => !semver.satisfies(version, range) || !semver.lt(version, min)),
    `the checker cited a version outside ${o.selector} below ${min} as the reason the ` +
      `override is needed:\n${verdictLine}`,
  ).toEqual([]);
}

/**
 * The `override-region` the scaffold's RENDERED osv-scan caller passes to the reusable —
 * read from the generated file, so the region under test is the one the project ships.
 */
async function renderedOverrideRegion(projectDir: string): Promise<unknown> {
  const caller = parseYaml(
    await readFile(path.join(projectDir, '.github/workflows/osv-scan.yml'), 'utf8'),
  ) as { jobs?: Record<string, { with?: Record<string, unknown> }> };
  return caller.jobs?.['osv-scan']?.with?.['override-region'];
}

/** The tool's line for an empty checked region, byte for byte. */
const LEDGER_VACUOUS_HAND_AUTHORED =
  'No entries in region(s) hand-authored — nothing was checked. A vacuous pass is not a pass.\n';
/** The action's notice for that line, byte for byte. */
const LEDGER_NOTICE_HAND_AUTHORED =
  '::notice title=Ledger firing::region(s) hand-authored of osv-scanner.toml hold no ' +
  '[[PackageOverrides]] entry, so there was nothing to check. The first entry added there ' +
  'is checked by the run that adds it.\n';
/** A package no scaffold installs, so an override naming it can fire no line. */
const LEDGER_STALE_PROBE = 'gco-ledger-firing-stale-probe';

/**
 * Where root `openapi:codegen` writes each HTTP worker's and Go service's generated code, relative to the project: it
 * regenerates every one of them (gco-devkit#1142), not only the first of each type.
 */
function generatedDirs(components: readonly ScenarioComponent[]): string[] {
  return components.flatMap((c) =>
    isHttpWorker(c)
      ? [`${workerDir(c.name)}/src/generated/`]
      : c.type === 'go'
        ? [`${goDir(c.name)}/pkg/api/`]
        : [],
  );
}

/** `semgrep.json`'s `paths.scanned`, or none when the report carries no such list: the file's one reader of it. */
function semgrepScannedPaths(report: unknown): string[] {
  const scanned = (report as { paths?: { scanned?: unknown } } | undefined)?.paths?.scanned;
  return Array.isArray(scanned) ? scanned.filter((p): p is string => typeof p === 'string') : [];
}

/** `semgrep.json`'s ERROR-severity results, as path and rule id. */
function semgrepErrorFindings(report: unknown): { path: string; checkId: string }[] {
  const results = (report as { results?: unknown } | undefined)?.results;
  if (!Array.isArray(results)) return [];
  return results
    .filter((r) => (r as { extra?: { severity?: unknown } }).extra?.severity === 'ERROR')
    .map((r) => {
      const { path: p, check_id: checkId } = r as { path?: unknown; check_id?: unknown };
      return { path: String(p), checkId: String(checkId) };
    });
}

describe('run — root checks (full-multi-stack) [run]', () => {
  let scaffold: GeneratedScaffold;
  // Installed on first use, not in `beforeAll`: `npm ci` reaches the registry, and only
  // the two scan:osv rows need it.
  let ledger: Promise<LedgerFiring> | undefined;
  const ledgerFiring = (): Promise<LedgerFiring> => (ledger ??= prepareLedgerFiring());

  afterAll(async () => {
    if (ledger !== undefined) await (await ledger.catch(() => undefined))?.dispose();
  });

  beforeAll(async () => {
    if (gate.skip) return;
    // full-multi-stack — superset scaffold that exercises the openapi family
    // (workers + Go) AND root-wide scan/deps checks via the shared install.
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
    // The root `openapi:codegen` drives each Go service's `make openapi-codegen`,
    // which needs the pinned `oapi-codegen`; a clean CI runner has none (packed run
    // 44161895440: `oapi-codegen: No such file or directory`).
    await installGoTools(['oapi-codegen']);
  }, 15 * 60_000);

  // ── the maturity gate ───────────────────────────────────────────
  //
  // globalSetup resolved the shared scaffold's lockfile under the maturity gate the
  // scaffolder emitted, `minimumReleaseAge` and its exclude list untouched (owner
  // 2026-11-15: test the setup the user gets), so the row grades the template's own
  // values.
  it.skipIf(gate.skip)(
    `the maturity gate — pnpm applies the shipped window and exemption list (${gate.reason})`,
    async () => {
      // The gate pnpm applies in the scaffold under the run's own environment. A
      // `pnpm_config_minimum_release_age` (or `_exclude`) set there overrides
      // `pnpm-workspace.yaml`, so every scaffold would resolve relaxed while the file
      // still says 10080. This reads the
      // effective value under the same environment. A flag passed to the resolving
      // install itself is not visible here; `generate.unit.test.ts` pins that call.
      const age = await runCommand('pnpm', ['config', 'get', 'minimumReleaseAge'], {
        cwd: scaffold.projectDir,
        timeout: 60_000,
      });
      expect(age.exitCode, age.output.slice(-1000)).toBe(0);
      expect(age.stdout.trim(), 'the effective gate in the scaffold is the shipped 7 days').toBe(
        '10080',
      );
      const exclude = await runCommand('pnpm', ['config', 'get', 'minimumReleaseAgeExclude'], {
        cwd: scaffold.projectDir,
        timeout: 60_000,
      });
      expect(exclude.exitCode, exclude.output.slice(-1000)).toBe(0);
      // pnpm prints a list as JSON and a scalar (or an unset key) bare, so parse
      // leniently and let the assertion name the failure.
      let effectiveExclude: unknown = exclude.stdout.trim();
      try {
        effectiveExclude = JSON.parse(exclude.stdout) as unknown;
      } catch {
        // not JSON: compared as the raw string, which never equals the list
      }
      // The first-party scope, and any security exemption (tech-stack.md §4) in the one
      // form the release-age reader accepts, an exact `name@x.y.z`. The weekly cleanup
      // removes those, so none is named here.
      expect(
        Array.isArray(effectiveExclude)
          ? (effectiveExclude as unknown[]).filter(
              (entry) => typeof entry !== 'string' || !EXACT.test(entry),
            )
          : effectiveExclude,
        'the effective exclude list in the scaffold is the shipped one',
      ).toEqual(['@galanov-and-co/*']);
    },
    6 * 60_000,
  );

  // ── release-deps ───────────────────────────────────────────────────────
  //
  // `create` writes each released node package's `release-deps.txt` after its install; the shared scaffold is
  // built without one, so each row writes the pins in its own copy, from the scaffold's real lockfile. The positive
  // proves the write read every node package release-please releases (one line each, and a non-empty closure in
  // each pin) and that `--check`, the workflow's command, then passes.
  const releasedNodePackages = async (dir: string): Promise<string[]> => {
    const config = JSON.parse(
      await readFile(path.join(dir, '.github/release-please-config.json'), 'utf8'),
    ) as { packages: Record<string, { 'release-type': string }> };
    return Object.entries(config.packages)
      .filter(([, entry]) => entry['release-type'] === 'node')
      .map(([pkg]) => pkg);
  };
  const releaseDeps = (cwd: string, ...args: string[]) =>
    runCommand('node', ['scripts/release-deps.mjs', ...args], { cwd, timeout: 60_000 });

  it.skipIf(gate.skip)(
    `release-deps — writes every released node package's release-deps.txt, then --check passes (${gate.reason})`,
    async () => {
      const packages = await releasedNodePackages(scaffold.projectDir);
      expect(packages.length, 'the scaffold releases node packages').toBeGreaterThan(0);
      const { write, pins, check } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const write = await releaseDeps(copy);
          const pins = await Promise.all(
            packages.map(async (pkg) =>
              (await readFile(path.join(copy, pkg, 'release-deps.txt'), 'utf8').catch(() => ''))
                .split('\n')
                .filter((line) => line !== '' && !line.startsWith('#')),
            ),
          );
          return { write, pins, check: await releaseDeps(copy, '--check') };
        },
        { label: 'release-deps-pos', reads: WITHOUT_NODE_MODULES },
      );
      expect(write.exitCode, write.output.slice(-2000)).toBe(0);
      expect(write.stdout.trim().split('\n').sort()).toEqual(
        packages.map((pkg) => `release-deps: wrote ${pkg}/release-deps.txt`).sort(),
      );
      pins.forEach((lines, i) =>
        expect(lines.length, `${packages[i]}'s closure`).toBeGreaterThan(0),
      );
      expect(check.exitCode, check.output.slice(-2000)).toBe(0);
      expect(check.stdout.trim()).toBe(`release-deps: ${packages.length} release-deps.txt current`);
    },
    SCAFFOLD_COPY_ALLOWANCE_MS + 60_000,
  );

  it.skipIf(gate.skip)(
    'release-deps — fails naming a package whose release-deps.txt is missing [negative]',
    async () => {
      const [pkg] = await releasedNodePackages(scaffold.projectDir);
      const { write, check } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          const write = await releaseDeps(copy);
          if (write.exitCode === 0) await rm(path.join(copy, pkg!, 'release-deps.txt'));
          return { write, check: await releaseDeps(copy, '--check') };
        },
        { label: 'release-deps-neg', reads: WITHOUT_NODE_MODULES },
      );
      expect(write.exitCode, write.output.slice(-2000)).toBe(0);
      expect(check.exitCode, check.output.slice(-2000)).toBe(1);
      expect(check.output).toContain(`release-deps: ${pkg}/release-deps.txt is missing`);
      expect(check.output).toContain(
        'release-deps: run `node scripts/release-deps.mjs` and commit what it writes',
      );
    },
    SCAFFOLD_COPY_ALLOWANCE_MS + 60_000,
  );

  // ── deps:overrides:check ───────────────────────────────────────────────
  //
  // The checker re-resolves the lockfile about ten times, so both rows bound it the
  // same way. Its limit is the slowest run the CI fleet measured without hitting the
  // old 10-minute limit, 594.6 s, doubled and rounded up. Each row's bound is that
  // limit plus the measured worst case of the row's other work, rounded up to the
  // minute: for the positive, parsing the output and reading the manifest; and at
  // most 53.3 s for the negative's copy without `node_modules`, the slowest CI run of
  // the secret-scan positive below, which makes the same copy and scans it too.
  const OVERRIDES_CHECK_TIMEOUT_MS = 20 * 60_000;
  const OVERRIDES_ROW_TIMEOUT_MS = 21 * 60_000;
  it.skipIf(gate.skip)(
    `deps:overrides:check — runs + inspects overrides (${gate.reason})`,
    async () => {
      // Each probe re-resolves the lockfile. 80 s on a laptop, past the earlier
      // 4-minute limit on a shared fleet box (packed run 44161895440), where the
      // kill landed inside the probe window and left the SHARED scaffold's
      // overrides stripped for every later row.
      const result = await runCommand('pnpm', ['run', 'deps:overrides:check'], {
        cwd: scaffold.projectDir,
        timeout: OVERRIDES_CHECK_TIMEOUT_MS,
      });
      // NON-VACUITY — and the old form of it is why gco-devkit#501 shipped.
      // It was `/override/i.test(result.output)`, which the no-op message of
      // `check-stale-overrides@2` — `No overrides found in package.json.` —
      // satisfies by itself. The scaffolder's catalog pinned that major for
      // months; pnpm ignores `pnpm.overrides` in package.json, so every
      // scaffolded project ran a green check that had inspected nothing, and
      // this row could not tell. Assert the checker NAMED THE SOURCE IT READ
      // instead: the 2.x no-op message does not contain this header, and no
      // wording that reads package.json can produce it.
      expect(
        result.output,
        `deps:overrides:check never named pnpm-workspace.yaml — it inspected nothing ` +
          `(the gco-devkit#501 shape):\n${result.output.slice(-2000)}`,
      ).toContain('pnpm-workspace.yaml → overrides');

      // THE EXIT CODE IS THREE-WAY (0 clean / 1 removable / 2 could-not-run).
      // 2 is a hard failure here: a fresh scaffold the checker cannot read is
      // exactly the state this row exists to deny.
      expect(
        result.exitCode,
        `deps:overrides:check COULD NOT RUN against a fresh scaffold:\n` +
          `${result.output.slice(-2000)}`,
      ).not.toBe(2);

      // EVERY GRADED OVERRIDE MUST BE THE HARNESS'S OWN OR THE TEMPLATE'S ONE, AND
      // NOTHING ELSE.
      //
      // MEASURED 2026-09-22 against a full-fat `--published` scaffold, a fresh
      // project exits 1 purely on the `peerDependencyRules.allowedVersions` half —
      // the allowances the template ships that suppress nothing (five on that
      // date; gco-devkit#213 later retired `eslint-plugin-import>eslint`, leaving
      // `eslint-plugin-jsx-a11y>eslint`, `eslint-plugin-react>eslint`,
      // `openapi-typescript>typescript`, `react-native-css-interop>tailwindcss`).
      // That is a template-content question tracked separately, so the exit code
      // alone is tolerated — but ONLY for that half.
      //
      // The overrides half holds four kinds of entry. `useLocalDeps` writes
      // one `link:` override per first-party package into every generated fixture,
      // which the checker reports as SKIPPED (a `link:` specifier has no floor to
      // compare against); those lines are the harness's. The template emits
      // the floors `overridesFor` gives this shape. Each decidable one (a bare
      // or `name@range` key) must grade NEEDED; today the template emits none.
      // Since gco-devkit#1172 it emits parent-scoped floors,
      // each graded `SKIPPED — undecidable`, and `catalog:` entries, which have no
      // floor to compare (`isCatalogEntry`). Anything else in the section is the
      // scaffolder emitting a suppression that suppresses nothing.
      const section = overridesSectionVerdicts(result.output);
      // Non-vacuity of the filter: the section really did hold the harness's
      // link overrides, so an empty remainder below is the template being clean
      // and not the reader having missed the section entirely.
      expect(
        section.filter((line) => line.startsWith('@galanov-and-co/')).length,
        `the overrides section held no first-party link override — \`useLocalDeps\` no ` +
          `longer writes them, so this row is reading the wrong thing:\n` +
          result.output.slice(-2000),
      ).toBeGreaterThan(0);

      const emitted = await emittedOverrides(scaffold);
      const scopedAt = scopedOverridesAt(section, emitted, result.output);
      const decidable = emitted.filter(isDecidable);
      const decidableAt = decidableOverridesAt(section, emitted, result.output);
      decidable.forEach((o, i) => expectNeeded(o, section[decidableAt[i]! + 1] ?? ''));
      // With no decidable floor emitted, every entry in the section is a link or
      // a parent-scoped key, and the checker closes it with this note. It is the
      // expected verdict only while that holds; a decidable floor that went
      // undecided must still fail.
      const undecidedNote = 'no entry could be decided from the lockfile';

      expect(
        section.filter(
          (line, index) =>
            !decidableAt.includes(index) &&
            !decidableAt.includes(index - 1) &&
            !scopedAt.includes(index) &&
            !line.startsWith('@galanov-and-co/') &&
            !isCatalogEntry(line) &&
            !line.startsWith('SKIPPED —') &&
            !line.startsWith('every entry has') &&
            !(decidable.length === 0 && line === undecidedNote),
        ),
        `a freshly scaffolded project reported an override the scaffolder emitted ` +
          `beyond the floors overridesFor gives its shape — a suppression that ` +
          `suppresses nothing:\n${result.output.slice(-2000)}`,
      ).toEqual([]);
    },
    OVERRIDES_ROW_TIMEOUT_MS,
  );

  it.skipIf(gate.skip)(
    'deps:overrides:check — fails on a stale override [negative]',
    async () => {
      const { result, overrideKeys } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateStaleOverride(copy);
          // The mutation merges into the map the template already emits; it must
          // not replace it, or this row would stop exercising the shipped shape.
          const workspace = parseYaml(
            await readFile(path.join(copy, 'pnpm-workspace.yaml'), 'utf8'),
          ) as { overrides?: Record<string, string> };
          return {
            overrideKeys: Object.entries(workspace.overrides ?? {})
              .filter(([key, value]) => !key.startsWith('@galanov-and-co/') && value !== 'catalog:')
              .map(([key]) => key),
            result: await runCommand('pnpm', ['run', 'deps:overrides:check'], {
              cwd: copy,
              timeout: OVERRIDES_CHECK_TIMEOUT_MS,
              // The checker re-resolves with `pnpm install --lockfile-only`, which
              // reads the manifests, not `node_modules`; the one thing it takes from
              // the install is its own executable. The copy holds no `node_modules`,
              // so `pnpm exec` finds the shared scaffold's, the same file a whole
              // copy would carry. Copying `node_modules` cost this row more than a
              // third of its time with the byte copy the CI fleet uses.
              env: {
                PATH: [
                  path.join(scaffold.projectDir, 'node_modules', '.bin'),
                  process.env['PATH'] ?? '',
                ].join(path.delimiter),
              },
            }),
          };
        },
        { label: 'deps-overrides-neg', reads: WITHOUT_NODE_MODULES },
      );
      const emitted = await emittedOverrides(scaffold);
      expect(overrideKeys).toEqual([
        ...emitted.map((o) => o.selector),
        mutations.STALE_OVERRIDE_NAME,
      ]);
      // EXACT CODE, NOT `not.toBe(0)`. The check has a three-way contract and
      // reserves 2 for "could not run", so a bare non-zero is satisfied by a
      // checker that never graded the mutation — which is precisely what the
      // old mutation produced once the pin reached 3.x, because it also wrote
      // `pnpm.overrides` into package.json and the checker reports that block
      // as an error (measured: exit 2). 1 is the staleness verdict, and it is
      // the only code that says the injected defect was seen.
      expect(
        result.exitCode,
        `deps:overrides:check must report the injected override at exit 1 ` +
          `(2 = could not run, and grades nothing):\n${result.output.slice(-2000)}`,
      ).toBe(1);
      // Pin the finding, so nothing else can stand in for the entry this row
      // injected — not the allowedVersions half, which legitimately reports
      // staleness of its own, not the harness's first-party `link:` overrides,
      // which the checker lists as SKIPPED in the same section, and not the
      // template's own floors (each heading and verdict line, whatever that
      // verdict is — the positive row above judges it). Everything else in that
      // section is exactly the mutation.
      const section = overridesSectionVerdicts(result.output);
      const scopedAt = scopedOverridesAt(section, emitted, result.output);
      const decidableAt = decidableOverridesAt(section, emitted, result.output);
      expect(
        section.filter(
          (line, index) =>
            !decidableAt.includes(index) &&
            !decidableAt.includes(index - 1) &&
            !scopedAt.includes(index) &&
            !line.startsWith('@galanov-and-co/') &&
            !isCatalogEntry(line) &&
            !line.startsWith('SKIPPED —') &&
            !line.startsWith('every entry has'),
        ),
        `the injected override was not the thing reported under ` +
          `\`pnpm-workspace.yaml → overrides\`:\n${result.output.slice(-2000)}`,
      ).toEqual([
        `${mutations.STALE_OVERRIDE_NAME} (${mutations.STALE_OVERRIDE_VERSION})`,
        `NOT USED — no dependency resolves ${mutations.STALE_OVERRIDE_NAME} — the override reaches nothing`,
      ]);
    },
    OVERRIDES_ROW_TIMEOUT_MS,
  );

  // ── scan:semgrep ───────────────────────────────────────────────────────
  // The positive runs below the `openapi:codegen:check` positive, after codegen
  // has written the generated code into the shared scaffold, so it proves
  // semgrep reads that code too.
  it.skipIf(gate.skip)(
    'scan:semgrep — fails on an injected eval() ERROR pattern [negative]',
    async () => {
      const { result, report } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateSemgrepEval(copy);
          // Bare form here, deliberately, while the positive leg above passes `.`
          // literally. This leg's subject is the wrapper's ERROR gate, not the
          // shipped scan-paths value, and the `eval()` mutation lands in a
          // component subtree that `.` and the cwd default cover identically.
          const run = await runCommand('pnpm', ['run', 'scan:semgrep'], {
            cwd: copy,
            timeout: 10 * 60_000,
          });
          // Read the report INSIDE the copy's lifetime — `withMutatedCopy`
          // deletes the copy the moment the body returns.
          const raw = await readFile(path.join(copy, 'semgrep.json'), 'utf-8').catch(
            () => undefined,
          );
          return { result: run, report: raw };
        },
        // semgrep runs in a container and its `.semgrepignore` skips every
        // `node_modules`, so the copy leaves them out.
        { label: 'semgrep-neg', reads: WITHOUT_NODE_MODULES },
      );
      // EXIT 1 AND THE FINDING, NOT MERELY NON-ZERO. The wrapper exits 1 both on
      // ERROR findings and when the scan did not run, and `pnpm run` exits 1
      // with no output of semgrep's at all when the copy cannot run the script
      // (a missing tool or file fails in under a second). Each of those
      // satisfies `not.toBe(0)` while proving nothing about the gate.
      expect(
        result.exitCode,
        `scan:semgrep must FAIL (1) on an injected command-injection sink:\n` +
          result.output.slice(-2000),
      ).toBe(1);
      // Attribution on the ECHO-STRIPPED output: the script body `pnpm run`
      // echoes contains every one of its own messages.
      const emitted = withoutCommandEcho(result.output);
      expect(
        emitted,
        `the failure must be the wrapper's ERROR verdict:\n${emitted.slice(-2000)}`,
      ).toMatch(/^semgrep: [1-9]\d* ERROR-level finding\(s\)$/m);
      expect(emitted).not.toContain('the scan did not run');
      // And the ERROR findings are the injected sink and nothing else, read
      // from the report rather than the table.
      expect(report, 'scan:semgrep wrote no semgrep.json in the copy').toBeDefined();
      const errors = semgrepErrorFindings(JSON.parse(report!));
      expect(errors.length, 'semgrep.json holds no ERROR finding').toBeGreaterThan(0);
      expect(
        [...new Set(errors.map((e) => `${e.path} ${e.checkId}`))],
        `the ERROR findings must all be ${mutations.SEMGREP_PROBE_RULE} on the probe`,
      ).toEqual([`${mutations.SEMGREP_PROBE_FILE} ${mutations.SEMGREP_PROBE_RULE}`]);
    },
    14 * 60_000,
  );

  // ── scan:osv — vulnerability half positive+no-op, licence half 3-phase ──
  //
  // ONE claim id (`root:scan:osv`), two halves with different provable
  // properties. `run-scenario-matrix` asserts claim-id uniqueness, so the
  // licence negative EXTENDS this claim rather than adding a second one.
  //
  // NETWORK: the licence half resolves every licence through the deps.dev API
  // and has no offline mode — osv-scanner refuses outright rather than
  // degrading. It is deliberately NOT guarded behind a network-available
  // predicate: a check that skips silently when the network is down reports
  // green while proving nothing, which is the exact failure this gate exists
  // to remove. The cost is that a deps.dev outage turns this red, so every
  // assertion below routes its message through `describeLicenseOutcome`, which
  // names WHICH failure occurred — gate did not fire vs. could not reach
  // deps.dev.
  it.skipIf(gate.skip)(
    'scan:osv — scans, resolves licences, and the copyleft probe is ABSENT from the clean scaffold [positive + no-op]',
    async () => {
      const result = await runCommand('pnpm', ['run', 'scan:osv'], {
        cwd: scaffold.projectDir,
        timeout: 10 * 60_000,
      });
      // The VULNERABILITY half stays positive+no-op only — its result
      // depends on the live OSV DB, so a clean scaffold may or may not be
      // vuln-free and the exit code is not assertable.
      expect(
        /osv-scanner|scanned|no issues|vulnerab/i.test(result.output),
        `scan:osv produced no scanner output — it may not have run:\n` + result.output.slice(-2000),
      ).toBe(true);

      // No-op proof for the LICENCE half: osv-scanner prints a licence
      // summary table only when `--licenses` actually resolved something. Its
      // absence means the licence half never ran — a scan that reports no
      // violations because it checked no licences is the vacuous pass.
      expect(
        licenseResolutionRan(result),
        `scan:osv did not resolve any licences — ${describeLicenseOutcome(result)}\n` +
          result.output.slice(-3000),
      ).toBe(true);

      // The UNMUTATED half of the negative pairing: the copyleft probe must be
      // ABSENT here. Paired with the negative below (probe PRESENT after the
      // mutation), that is what proves the mutation CAUSED the violation —
      // without it, a mutation failing for an unrelated reason reads as a
      // working gate.
      //
      // Deliberately NOT "zero licence violations". This fixture links devkit
      // packages via `useLocalDeps`, which drags create-gco-app's own
      // dependency graph into the scaffold's lockfile — `smol-toml` lands
      // there and resolves UNKNOWN, and no real scaffolded project depends on
      // create-gco-app at all. A zero-violations assertion here would be
      // asserting a property this fixture structurally cannot carry; that
      // property belongs to the `--published` scaffold proof, which is the
      // only run whose dependency graph is the real one.
      const cleanViolations = parseLicenseViolations(result);
      expect(
        cleanViolations.map((v) => v.packageName),
        `the copyleft probe ${mutations.COPYLEFT_PROBE.name} is ALREADY a ` +
          `licence violation on the clean scaffold, so the negative ` +
          `below cannot attribute anything to its mutation. ` +
          `${describeLicenseOutcome(result)}`,
      ).not.toContain(mutations.COPYLEFT_PROBE.name);

      // LEDGER HALF (gco-devkit#237). CI runs the `ledger-firing` action on this scan's
      // log with the region the project's own caller passes, so both come from here: the
      // region from the RENDERED workflow, the log from this run, written outside the
      // scaffold. The action's `run:` bodies execute verbatim (`harness/ledger-firing.ts`).
      const region = await renderedOverrideRegion(scaffold.projectDir);
      expect(region, "the rendered osv-scan caller must pass a generated ledger's region").toBe(
        'hand-authored',
      );
      const firing = await ledgerFiring();
      const log = await firing.writeLog(result.output);

      // A fresh scaffold's hand-authored region is empty by design, so the check passes
      // with its notice. Pinned whole: the vacuous line on stderr is the tool's proof that
      // it parsed THIS ledger's markers and found the region empty.
      expect(
        await firing.check({ cwd: scaffold.projectDir, log, region: 'hand-authored' }),
      ).toEqual({
        code: 0,
        stdout: LEDGER_NOTICE_HAND_AUTHORED,
        stderr: LEDGER_VACUOUS_HAND_AUTHORED,
      });

      // Why the template must not pass `all`: the scaffolder emits the baseline half
      // whatever the project installs, so `all` fails a correct fresh ledger on baseline
      // entries alone (licenses.md §6). Also the no-op proof for the log: the tool read
      // fired lines from it, and some baseline entries matched one.
      const all = await firing.check({ cwd: scaffold.projectDir, log, region: 'all' });
      const counts =
        /^Checked (\d+) override\(s\) in region\(s\) baseline, hand-authored against (\d+) fired line\(s\); \d+ generated first-party exempt \(over-emitted by design\)\.\n$/.exec(
          all.stdout,
        );
      expect({ code: all.code, stdout: counts !== null }, all.stdout + all.stderr).toEqual({
        code: 1,
        stdout: true,
      });
      expect(Number(counts?.[2]), 'the scan log fired no override line at all').toBeGreaterThan(0);
      // Measured on this scenario (2026-10-14): `full-multi-stack` does not install
      // `ffmpeg-static`, and it links every first-party package to the checkout
      // (`useLocalDeps`), `@galanov-and-co/agent-claude` among them. A linked package's
      // own dependencies are not in the scaffold's lockfile, so the Claude Agent SDK and
      // its eight platform binaries, which a project installed from the registry
      // resolves under that harness, fire nothing here. parse-cache-control reaches a
      // scaffold only through ffmpeg-static's @derhuerst/http-basic (lighthouse 13 does
      // not depend on it), so it fires nothing here either. A template change
      // that adds or drops a baseline entry, or a scenario change that installs one of
      // these, moves this line.
      const unfired = [
        'parse-cache-control',
        'ffmpeg-static',
        '@anthropic-ai/claude-agent-sdk',
        '@anthropic-ai/claude-agent-sdk-darwin-arm64',
        '@anthropic-ai/claude-agent-sdk-darwin-x64',
        '@anthropic-ai/claude-agent-sdk-linux-arm64',
        '@anthropic-ai/claude-agent-sdk-linux-arm64-musl',
        '@anthropic-ai/claude-agent-sdk-linux-x64',
        '@anthropic-ai/claude-agent-sdk-linux-x64-musl',
        '@anthropic-ai/claude-agent-sdk-win32-arm64',
        '@anthropic-ai/claude-agent-sdk-win32-x64',
      ];
      expect(all.stderr).toBe(
        `\n${unfired.length} override(s) fired nothing:\n\n` +
          unfired
            .map(
              (name) =>
                `  ${name} [baseline] — no matching line; misspelled or no longer in the graph\n`,
            )
            .join('') +
          '\nAn override that suppresses nothing is stale policy. Correct the name or delete the entry.\n',
      );
    },
    14 * 60_000,
  );

  it.skipIf(gate.skip)(
    'scan:osv ledger — FAILS on a hand-authored override that fires no line [negative]',
    async () => {
      const region = await renderedOverrideRegion(scaffold.projectDir);
      expect(region).toBe('hand-authored');
      const firing = await ledgerFiring();
      const { scan, run } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          // Below the END marker: the hand-authored region, the one this region checks.
          await appendFile(
            path.join(copy, 'osv-scanner.toml'),
            `\n[[PackageOverrides]]\nname = "${LEDGER_STALE_PROBE}"\nlicense.ignore = true\n` +
              `reason = "T3 probe: names a package no scaffold installs, so it fires no line."\n`,
          );
          const scan = await runCommand('pnpm', ['run', 'scan:osv'], {
            cwd: copy,
            timeout: 10 * 60_000,
          });
          const log = await firing.writeLog(scan.output);
          return { scan, run: await firing.check({ cwd: copy, log, region: 'hand-authored' }) };
        },
        // As the licence negative; the check reads `osv-scanner.toml` from the copy.
        { label: 'ledger-firing-neg', reads: osvScan(scaffold.scenario.components) },
      );
      // The scan must have RUN, or a log with no fired lines would fail any entry.
      expect(licenseResolutionRan(scan), describeLicenseOutcome(scan)).toBe(true);
      expect(run.stdout).toMatch(
        /^Checked 1 override\(s\) in region\(s\) hand-authored against [1-9]\d* fired line\(s\); \d+ generated first-party exempt \(over-emitted by design\), [1-9]\d* baseline NOT CHECKED \(pass --region baseline to include\)\.\n$/,
      );
      expect({ code: run.code, stderr: run.stderr }).toEqual({
        code: 1,
        stderr:
          '\n1 override(s) fired nothing:\n\n' +
          `  ${LEDGER_STALE_PROBE} [hand-authored] — no matching line; misspelled or no longer in the graph\n` +
          '\nAn override that suppresses nothing is stale policy. Correct the name or delete the entry.\n',
      });
    },
    20 * 60_000,
  );

  // ── scan:secrets:history ────────────────────────────────────────────────
  //
  // WHY `scan:secrets:history` AND NOT `scan:secrets`. The scaffold ships three
  // secret-scan scripts and only one of them is a gate. `scan:secrets` is `dir`
  // mode — a working-tree scan, local convenience only; `scan:secrets:history` is
  // what every CI caller runs (`secret-scan.yml` passes `scan-mode: history`
  // explicitly) and what the `main` ruleset requires. The difference was measured
  // on the most common real leak — a credential committed and then
  // removed in the next commit, which is what a developer does on noticing:
  // `dir` exits 0, `git` exits 1. Covering only `dir` here would be covering the
  // one mode that is not a gate.
  //
  // WHY EACH LEG BUILDS ITS OWN REPO. Acceptance scaffolds are not git repos
  // unless a test makes them one, and `scan:secrets:history` is fail-closed: on a
  // non-repo its in-container `git rev-parse --git-dir` pre-flight aborts saying
  // THE SCAN DID NOT RUN. So a naive positive would "fail" for a reason that looks
  // identical to a real detection. Both legs therefore run on a `withMutatedCopy`
  // copy — never the shared scaffold, which the read-only contract forbids
  // mutating and into which `git init` would write a `.git` every later test
  // inherits.
  it.skipIf(gate.skip)(
    'scan:secrets:history — scans the committed history of a clean scaffold [positive]',
    async () => {
      const { result, report } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await initGitHistory(copy);
          const run = await runCommand('pnpm', ['run', 'scan:secrets:history'], {
            cwd: copy,
            timeout: 6 * 60_000,
          });
          // Read the report INSIDE the copy's lifetime — `withMutatedCopy`
          // deletes the copy the moment the body returns.
          const raw = await readFile(path.join(copy, 'gitleaks.json'), 'utf-8').catch(
            () => undefined,
          );
          return { result: run, report: raw };
        },
        { label: 'secret-scan-history-pos', reads: WITHOUT_NODE_MODULES },
      );

      expect(
        result.exitCode,
        `scan:secrets:history should pass on a clean scaffold's history:\n` +
          result.output.slice(-2000),
      ).toBe(0);

      // No-op proof, part 1 — the scan wrote its report. A missing report
      // means the container never got far enough to produce one.
      expect(
        report,
        `scan:secrets:history wrote no gitleaks.json — the scan produced no ` +
          `report, so any claim about what it found is vacuous`,
      ).toBeDefined();
      expect(
        JSON.parse(report!),
        `a clean scaffold's report must be an empty finding array`,
      ).toEqual([]);

      // No-op proof, part 2 — and it traversed real commits. `[]` alone
      // proves nothing: it is exactly what a scan that reached NO commits writes.
      expect(
        countGitleaksCommitsScanned(result),
        `gitleaks reported no commits scanned — the scan was a no-op:\n` +
          result.output.slice(-2000),
      ).toBeGreaterThan(0);
    },
    10 * 60_000,
  );

  it.skipIf(gate.skip)(
    'scan:secrets:history — fails on a credential committed into history [negative]',
    async () => {
      const { result, secret, report } = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await initGitHistory(copy);
          const planted = await mutations.mutateCommittedSecret(copy);
          const run = await runCommand('pnpm', ['run', 'scan:secrets:history'], {
            cwd: copy,
            timeout: 6 * 60_000,
          });
          // Read the report INSIDE the copy's lifetime, as the positive does.
          const raw = await readFile(path.join(copy, 'gitleaks.json'), 'utf-8').catch(
            () => undefined,
          );
          return { result: run, secret: planted, report: raw };
        },
        // The finding is the planted commit, so the history needs only what
        // `pnpm run` and gitleaks read.
        { label: 'secret-scan-history-neg', reads: SECRET_HISTORY_NEGATIVE },
      );

      expect(
        result.exitCode,
        `scan:secrets:history must FAIL on a credential committed into the ` +
          `history:\n` +
          result.output.slice(-2000),
      ).not.toBe(0);

      // ANTI-VACUITY. A bare non-zero is not enough here — this script is
      // fail-CLOSED by design, so it also exits non-zero when it could not read
      // the repository at all. Those two failures are the opposite of each other
      // and a plain exit-code assertion cannot tell them apart, which is exactly
      // how a broken fixture would read as a working gate.
      //
      // Asserted against the ECHO-STRIPPED output: `pnpm run` prints the script
      // before running it, and the script's body contains every one of its own
      // error strings — so `not.toContain('the scan did not run')` against the raw
      // output can never pass, however well the scan worked.
      const emitted = withoutCommandEcho(result.output);
      expect(
        emitted,
        `the failure must be a DETECTION (gitleaks reporting leaks), not the ` +
          `fail-closed pre-flight aborting:\n` +
          emitted.slice(-2000),
      ).toMatch(/leaks found: [1-9]/);
      expect(
        emitted,
        `"the scan did not run" means the pre-flight aborted — the negative ` +
          `would then pass without gitleaks ever inspecting the fixture`,
      ).not.toContain('the scan did not run');

      // The finding, by file and rule id (security-scanning §1). Exactly the
      // probe: the second fixture sits where the scaffold's `.gitleaks.toml`
      // allowlists it, so gitleaks' defaults alone would report two findings.
      // One finding shows the scan read the scaffold's own config.
      expect(
        report,
        `scan:secrets:history wrote no gitleaks.json:\n` + emitted.slice(-2000),
      ).toBeDefined();
      const findings = (JSON.parse(report!) as { File: string; RuleID: string }[]).map(
        ({ File, RuleID }) => ({ File, RuleID }),
      );
      expect(
        findings,
        `gitleaks must report exactly the planted probe under ` +
          `${mutations.SECRET_PROBE_RULE}; a finding in ` +
          `${mutations.SECRET_ALLOWLISTED_PROBE_FILE} means the scaffold's ` +
          `allowlist was not applied`,
      ).toEqual([{ File: mutations.SECRET_PROBE_FILE, RuleID: mutations.SECRET_PROBE_RULE }]);

      // The `--redact` half of the contract: for a secret
      // scanner the finding IS the credential, so the scan must never echo it.
      // Checked on the RAW output, not the stripped one — a credential leaking
      // anywhere at all is the failure, including into a command echo.
      expect(
        result.output.includes(secret),
        `scan:secrets:history printed the matched credential verbatim — ` +
          `--redact is not in effect, and every CI surface downstream of this ` +
          `script publishes its output`,
      ).toBe(false);
    },
    12 * 60_000,
  );

  /**
   * Runs `scan:secrets:history` on a copy holding only what the scan reads, after
   * `plant` commits its fixtures, and returns the run with its parsed findings.
   * Asserts the run was a detection, never the fail-closed pre-flight.
   */
  async function historyFindings<T>(
    label: string,
    plant: (copy: string) => Promise<T>,
  ): Promise<{ output: string; planted: T; findings: { File: string; RuleID: string; Commit: string }[] }> {
    const { result, planted, report } = await withMutatedCopy(
      scaffold.projectDir,
      async (copy) => {
        await initGitHistory(copy);
        const fixtures = await plant(copy);
        const run = await runCommand('pnpm', ['run', 'scan:secrets:history'], { cwd: copy, timeout: 6 * 60_000 });
        const raw = await readFile(path.join(copy, 'gitleaks.json'), 'utf-8').catch(() => undefined);
        return { result: run, planted: fixtures, report: raw };
      },
      { label, reads: SECRET_HISTORY_NEGATIVE },
    );
    const emitted = withoutCommandEcho(result.output);
    expect(result.exitCode, `scan:secrets:history must FAIL on the planted history:\n` + emitted.slice(-2000)).toBe(1);
    expect(emitted, `the failure must be a detection:\n` + emitted.slice(-2000)).toMatch(/leaks found: [1-9]/);
    expect(emitted).not.toContain('the scan did not run');
    expect(report, `scan:secrets:history wrote no gitleaks.json:\n` + emitted.slice(-2000)).toBeDefined();
    const findings = (JSON.parse(report!) as { File: string; RuleID: string; Commit: string }[]).map(
      ({ File, RuleID, Commit }) => ({ File, RuleID, Commit }),
    );
    return { output: result.output, planted, findings };
  }

  // The scaffold's `.gitleaks.toml` adds two rules the upstream ruleset lacks. Each
  // fires on its random fixtures, by rule id, and the controls committed beside them
  // stay unreported: one fal finding and one header finding per planted header line.
  it.skipIf(gate.skip)(
    'scan:secrets:history — fails on a fal key and an Authorization: Key header, and passes their controls [negative]',
    async () => {
      const { output, planted, findings } = await historyFindings(
        'secret-scan-history-custom-rules',
        mutations.mutateCommittedCustomRuleSecrets,
      );

      expect(
        findings.map(({ File, RuleID }) => ({ File, RuleID })).sort((a, b) => a.File.localeCompare(b.File)),
        `each custom rule must report its own fixture, and no control may be reported`,
      ).toEqual(
        [
          { File: mutations.FAL_PAIR_PROBE_FILE, RuleID: mutations.FAL_KEY_RULE },
          ...Array.from({ length: mutations.HEADER_FIXTURE_COUNT }, () => ({
            File: mutations.HEADER_PROBE_FILE,
            RuleID: mutations.KEY_HEADER_RULE,
          })),
        ].sort((a, b) => a.File.localeCompare(b.File)),
      );
      for (const secret of planted) {
        expect(output.includes(secret), `scan:secrets:history printed a planted credential verbatim`).toBe(false);
      }
    },
    12 * 60_000,
  );

  // `git log -p` prints no diff for a merge commit unless asked, so a history scan
  // without its merge pass reads the merge and reports nothing in it.
  it.skipIf(gate.skip)(
    'scan:secrets:history — fails on a credential added only in a merge commit [negative]',
    async () => {
      const { output, planted, findings } = await historyFindings(
        'secret-scan-history-merge-only',
        mutations.mutateMergeOnlySecret,
      );

      // `-m` diffs the merge against each parent; the file is new against both.
      expect(
        findings,
        `the merge-only credential must be reported, in the merge commit, under ${mutations.SECRET_PROBE_RULE}`,
      ).toEqual([
        { File: mutations.MERGE_ONLY_PROBE_FILE, RuleID: mutations.SECRET_PROBE_RULE, Commit: planted.merge },
        { File: mutations.MERGE_ONLY_PROBE_FILE, RuleID: mutations.SECRET_PROBE_RULE, Commit: planted.merge },
      ]);
      expect(output.includes(planted.secret), `scan:secrets:history printed the credential verbatim`).toBe(false);
    },
    12 * 60_000,
  );

  it.skipIf(gate.skip)(
    'scan:osv — FAILS on a copyleft dependency injected into the lockfile [negative]',
    async () => {
      // `negativeCheck` throws when the mutation exits 0. For this check that
      // guard is necessary but NOT sufficient: `scan:osv` also exits non-zero
      // on pre-existing CVEs, so a non-zero exit alone would prove nothing
      // about the LICENCE gate. The discriminating assertion is the violation
      // row below — the exit-code guard only catches the degenerate case.
      const result = await negativeCheck(
        scaffold,
        {
          id: 'root:scan:osv(licence)',
          name: 'scan:osv',
          timeout: 10 * 60_000,
          reads: osvScan(scaffold.scenario.components),
        },
        mutations.mutateCopyleftLockfileEntry,
      );

      const probe = mutations.COPYLEFT_PROBE;
      const violations = parseLicenseViolations(result);
      const hit = violations.find((v) => v.packageName === probe.name);

      expect(
        hit,
        `scan:osv did NOT flag the injected copyleft package ` +
          `${probe.name}@${probe.version} (${probe.license}) — ` +
          `${describeLicenseOutcome(result)}.\n` +
          `If licence resolution ran and found nothing, the licence gate is ` +
          `broken (is \`--licenses\` still on scan:osv? is ${probe.name} now ` +
          `covered by a PackageOverrides entry?). If it could not reach ` +
          `deps.dev, this is an environment failure, not a gate failure.\n` +
          result.output.slice(-3000),
      ).toBeDefined();

      // Assert the PROPERTY, not deps.dev's exact string. `UNKNOWN` must never
      // pass — that is what a metadata gap or a half-reachable deps.dev also
      // produces, so it cannot prove the gate fired. But pinning `AGPL-3.0`
      // byte-for-byte would turn an upstream normalisation to `AGPL-3.0-only`
      // into a red run reading "the copyleft gate did not fire", which is a
      // false accusation against a working gate.
      expect(
        hit?.license,
        `${probe.name} was flagged, but as "${hit?.license}" — an UNKNOWN row ` +
          `is what a metadata gap or a half-reachable deps.dev also produces, ` +
          `so it does not prove the copyleft gate fired.`,
      ).not.toBe('UNKNOWN');
      expect(
        hit?.license,
        `${probe.name} was flagged as "${hit?.license}", which is not the ` +
          `copyleft family this probe pins (${probe.license}). Either its ` +
          `licence metadata changed upstream or the wrong package was injected.`,
      ).toMatch(/AGPL/i);
    },
    20 * 60_000,
  );

  // ── gco-doctor — the placeholder lifecycle ──────────────────────────────
  it.skipIf(gate.skip)(
    'gco-doctor — ERRORS on a fresh scaffold (un-replaced placeholders) [negative-equivalent]',
    async () => {
      const result = await runCommand('pnpm', ['exec', 'gco-doctor'], {
        cwd: scaffold.projectDir,
        timeout: 4 * 60_000,
      });
      // gco-doctor "errors" on a fresh scaffold BY DESIGN (un-replaced
      // `__PLACEHOLDER__` meta, D1 IDs, logos) — this IS its negative.
      expect(
        result.exitCode,
        `gco-doctor should ERROR on a fresh scaffold with un-replaced ` +
          `placeholders (its negative IS the lifecycle):\n` +
          result.output.slice(-2000),
      ).not.toBe(0);
      expect(
        /placeholder/i.test(result.output),
        `gco-doctor failure should name the un-replaced placeholders`,
      ).toBe(true);
      // The meta description's placeholder is a message in the product's English source catalog, and the other
      // placeholders would satisfy the assertion above without it.
      // The one line the doctor prints for it (`output.ts`: icon, `file:line`, message), found whole: the token
      // is the message of `seo.home.description`, so the line is that message's line in the catalog.
      const catalog = (
        await readFile(path.join(scaffold.projectDir, 'i18n/en.json'), 'utf-8')
      ).split('\n');
      const line =
        catalog.findIndex(
          (text) => text.trim() === '"message": "__PLACEHOLDER_SITE_DESCRIPTION__",',
        ) + 1;
      expect(
        line,
        'the scaffold holds the description token as a message in i18n/en.json',
      ).toBeGreaterThan(0);
      const printed = result.output.split('\n');
      expect(
        printed,
        'gco-doctor should report the placeholder meta description by file and line',
      ).toContain(`  ✗ i18n/en.json:${line} — Meta description is placeholder`);
      expect(
        printed.filter((text) => text.includes('Meta description is placeholder')),
      ).toHaveLength(1);
    },
    6 * 60_000,
  );

  it.skipIf(gate.skip)(
    'gco-doctor — PASSES once placeholders are replaced [positive-equivalent]',
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await replacePlaceholders(copy);
          // The placeholder in the English source changed one message, so its translations are stale until the
          // product's next translate run: the fake one, as in globalSetup.
          const fill = await pseudoFill(copy, path.dirname(copy));
          console.log(`[run-root-checks] gco-doctor-pos re-filled: ${JSON.stringify(fill)}`);
          // The description was translated, not copied: the flag went with the token, so the fake client was
          // called, and the pseudo-locale holds its own form of the new copy.
          const english = JSON.parse(
            await readFile(path.join(copy, 'i18n/en.json'), 'utf-8'),
          ) as Record<string, { message: string; translate?: boolean }>;
          const pseudo = JSON.parse(
            await readFile(path.join(copy, 'i18n/en-XA.json'), 'utf-8'),
          ) as Record<string, string>;
          expect(
            english['seo.home.description']?.translate,
            'the flag is removed with the token',
          ).toBeUndefined();
          expect(fill.calls, 'the fake translate run called no model').toBeGreaterThan(0);
          expect(pseudo['seo.home.description']).not.toBe(english['seo.home.description']?.message);
          expect(pseudo['seo.home.description']).toMatch(/^\u2063\u2063\[/);
          // And in a real language the lock records a model's translation of it, where the scaffold recorded a copy.
          const lock = JSON.parse(
            await readFile(path.join(copy, 'i18n/translate.lock'), 'utf-8'),
          ) as {
            entries: Record<string, Record<string, { kind: string }>>;
          };
          const real = Object.keys(lock.entries).find((tag) => tag !== 'en-XA' && tag !== 'ar-XB');
          expect(real, 'the scaffold ships a real language').toBeDefined();
          expect(
            lock.entries[real ?? '']?.['seo.home.description']?.kind,
            `${real}: seo.home.description`,
          ).toBe('model');
          return runCommand('pnpm', ['exec', 'gco-doctor'], {
            cwd: copy,
            timeout: 4 * 60_000,
          });
        },
        { label: 'gco-doctor-pos' },
      );
      expect(
        result.exitCode,
        `gco-doctor should PASS after placeholders are replaced — the ` +
          `positive half of the lifecycle:\n` +
          result.output.slice(-2500),
      ).toBe(0);
    },
    // 6 min for the work in the copy, and the full-multi-stack copy on top of it.
    6 * 60_000 + SCAFFOLD_COPY_ALLOWANCE_MS,
  );

  // ── openapi:codegen:check (root) ───────────────────────────────────────
  it.skipIf(gate.skip)(
    'openapi:codegen:check — passes with non-empty generated artifacts [positive]',
    async () => {
      // Codegen no-op rule — run `openapi:codegen` ONCE so the generated
      // consumer artifacts exist; an empty-vs-empty check is a false pass.
      const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
        cwd: scaffold.projectDir,
        env: goEnv(),
        timeout: 10 * 60_000,
      });
      expect(
        gen.exitCode,
        `root openapi:codegen failed — cannot test the check:\n` + gen.output.slice(-2500),
      ).toBe(0);
      // The worker's generated dir must now be non-empty (the no-op proof).
      const { countFilesRecursive } = await import('../harness/run.js');
      const generatedCount = await countFilesRecursive(
        path.join(scaffold.projectDir, 'edge/workers/api/src/generated'),
      );
      expect(
        generatedCount,
        `openapi codegen produced no generated artifacts — a codegen ` +
          `check over an empty dir is a false pass`,
      ).toBeGreaterThan(0);

      const check = await runCommand('pnpm', ['run', 'openapi:codegen:check'], {
        cwd: scaffold.projectDir,
        env: goEnv(),
        timeout: 10 * 60_000,
      });
      expect(
        check.exitCode,
        `openapi:codegen:check should pass with up-to-date artifacts:\n` +
          check.output.slice(-2500),
      ).toBe(0);
    },
    20 * 60_000,
  );

  // ── scan:semgrep, after codegen ────────────────────────────────────────
  // Below the `openapi:codegen:check` positive, which runs root
  // `openapi:codegen` into the shared scaffold: this is the suite's one semgrep
  // run over the project (`run-ci-execution` skips its `scan:semgrep` step,
  // naming this row as its cover). It asserts semgrep's `paths.scanned`
  // includes each Worker's `src/generated/` and each Go service's `pkg/api/`.
  // `paths.scanned > 0` holds before codegen too; the Workers'
  // `src/generated/` paths, which only codegen writes, pin the order.
  it.skipIf(gate.skip)(
    'scan:semgrep — scans the scaffold; resolved scan-paths non-empty [positive]',
    async () => {
      // `.` LITERALLY, not a bare `pnpm run scan:semgrep`. Both scan the same
      // tree — semgrep with no positional target defaults to the working
      // directory — but only this form executes the string the emitted caller
      // actually ships (`scan-paths: "."` → `pnpm scan:semgrep $SCAN_PATHS`).
      // With the bare form, the evidence that the shipped value is born green
      // rests on semgrep's default-target behaviour never changing, which is a
      // dependency on a vendor default that nothing in this repo would notice
      // breaking.
      const result = await runCommand('pnpm', ['run', 'scan:semgrep', '.'], {
        cwd: scaffold.projectDir,
        timeout: 10 * 60_000,
      });
      expect(
        result.exitCode,
        `scan:semgrep should pass (no ERROR findings) on a clean scaffold:\n` +
          result.output.slice(-2000),
      ).toBe(0);
      // No-op proof — semgrep.json's `paths.scanned` must be non-empty.
      const reportPath = path.join(scaffold.projectDir, 'semgrep.json');
      let report: unknown;
      try {
        report = JSON.parse(await readFile(reportPath, 'utf-8'));
      } catch {
        report = undefined;
      }
      const scannedPaths = semgrepScannedPaths(report);
      expect(scannedPaths.length, `semgrep scanned 0 files — the scan was a no-op`).toBeGreaterThan(
        0,
      );
      // A substring, not a prefix: whether semgrep reports `./edge/…` or
      // `edge/…` for a `.` target is its own business.
      const dirs = generatedDirs(scaffold.scenario.components);
      // Non-vacuity: the scenario has a later Worker and a later Go service.
      expect(dirs).toEqual(
        expect.arrayContaining([
          'edge/workers/api/src/generated/',
          'edge/workers/edge/src/generated/',
          'server/server/pkg/api/',
          'server/worker/pkg/api/',
        ]),
      );
      const unscanned = dirs.filter((dir) => !scannedPaths.some((p) => p.includes(dir)));
      expect(
        unscanned,
        `semgrep scanned nothing under ${unscanned.join(', ')}: it ran before ` +
          `openapi:codegen wrote the generated code, or skipped it ` +
          `(${String(scannedPaths.length)} paths scanned)`,
      ).toEqual([]);
    },
    14 * 60_000,
  );

  it.skipIf(gate.skip)(
    'openapi:codegen:check — fails when a generated artifact is edited [negative]',
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          // Populate generated artifacts first, then drift one.
          const gen = await runCommand('pnpm', ['run', 'openapi:codegen'], {
            cwd: copy,
            env: goEnv(),
            timeout: 10 * 60_000,
          });
          if (gen.exitCode !== 0) {
            throw new Error(`openapi:codegen setup failed in copy:\n` + gen.output);
          }
          await mutations.mutateWorkerCodegenDrift(copy, 'api');
          return runCommand('pnpm', ['run', 'openapi:codegen:check'], {
            cwd: copy,
            env: goEnv(),
            timeout: 10 * 60_000,
          });
        },
        { label: 'openapi-codegen-neg' },
      );
      expect(
        result.exitCode,
        `openapi:codegen:check must FAIL when a generated consumer artifact ` +
          `was hand-edited:\n` +
          result.output.slice(-2500),
      ).not.toBe(0);
    },
    24 * 60_000,
  );

  // ── openapi:manifest:check ─────────────────────────────────────────────
  it.skipIf(gate.skip)(
    'openapi:manifest:check — runs over the scaffold [positive]',
    async () => {
      const result = await runCommand('pnpm', ['run', 'openapi:manifest:check'], {
        cwd: scaffold.projectDir,
        env: goEnv(),
        timeout: 6 * 60_000,
      });
      expect(
        result.exitCode,
        `openapi:manifest:check should pass on a consistent scaffold:\n` +
          result.output.slice(-2000),
      ).toBe(0);
      // Proof of work: the check's own summary, naming every service it
      // discovered — each HTTP worker and Go service of the scaffold, all COVERED; a host serves no API.
      // pnpm's echo carries only the command, so an emptied or missing check
      // prints none of it.
      const services = scaffold.scenario.components
        .flatMap((c) =>
          isHttpWorker(c) ? [workerDir(c.name)] : c.type === 'go' ? [goDir(c.name)] : [],
        )
        .sort();
      const summary = manifestCoverageSummary(result.output);
      expect(
        summary,
        `openapi:manifest:check printed no coverage summary — it did not run:\n` +
          result.output.slice(-2000),
      ).toBeDefined();
      expect(services.length).toBeGreaterThan(0);
      expect({ ...summary, covered: [...summary!.covered].sort() }).toEqual({
        discovered: services.length,
        covered: services,
        missing: [],
        allCovered: true,
      });
    },
    8 * 60_000,
  );

  it.skipIf(gate.skip)(
    'openapi:manifest:check — fails when a worker is absent from config.yaml [negative]',
    async () => {
      const result = await withMutatedCopy(
        scaffold.projectDir,
        async (copy) => {
          await mutations.mutateOpenapiManifestMissing(copy);
          return runCommand('pnpm', ['run', 'openapi:manifest:check'], {
            cwd: copy,
            env: goEnv(),
            timeout: 6 * 60_000,
          });
        },
        { label: 'openapi-manifest-neg' },
      );
      expect(
        result.exitCode,
        `openapi:manifest:check must FAIL when a worker dir with an ` +
          `openapi:codegen script is missing from packages/openapi/config.yaml:\n` +
          result.output.slice(-1500),
      ).not.toBe(0);
      expect(
        /missing|t3-probe/i.test(result.output),
        `the failure should name the missing worker`,
      ).toBe(true);
    },
    10 * 60_000,
  );
});

/**
 * Replace EVERY placeholder `gco-doctor` checks so its placeholder-readiness
 * check passes — the POSITIVE half of the gco-doctor lifecycle.
 * gco-doctor flags these placeholder classes:
 *  1. text tokens — `__PLACEHOLDER_*__` (meta descriptions, theme color), the
 *     D1 `database_id = "placeholder-replace-with-<db>-actual-id"` in `wrangler.toml`,
 *     and the mobile `app.config.ts` `REPLACE_WITH_*` markers (EAS project id,
 *     Sentry org/project);
 *  2. template image files — website logo/favicon AND mobile app-icon/splash —
 *     detected by content hash; replaced with distinct (non-template) bytes so
 *     they no longer match the template.
 */
/** A source catalog entry, as far as the placeholder edit reads it. */
interface SourceEntry {
  message: string;
  translate?: boolean;
}

/**
 * Write the copy a product writes over a `__PLACEHOLDER_*__` message in `i18n/en.json`, as the key's own
 * `context` tells the developer to: the token replaced and, in the same edit, `"translate": false` removed, so
 * that translate translates the new copy. With the flag left in, translate would copy the English into every
 * language and `check` would accept it, so this row would pass on a path the template tells nobody to take.
 * A key with no token keeps its flag.
 */
async function writeSourceCatalogCopy(file: string): Promise<void> {
  const catalog = JSON.parse(await readFile(file, 'utf-8')) as Record<string, SourceEntry>;
  let written = 0;
  for (const entry of Object.values(catalog)) {
    if (!/__PLACEHOLDER_[A-Z_]+__/.test(entry.message)) continue;
    entry.message = entry.message.replace(
      /__PLACEHOLDER_[A-Z_]+__/g,
      'A real production value for acceptance testing purposes here.',
    );
    delete entry.translate;
    written += 1;
  }
  if (written === 0)
    throw new Error(`${file} holds no __PLACEHOLDER_*__ message: the edit this models is gone`);
  await writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, 'utf-8');
}

async function replacePlaceholders(projectDir: string): Promise<void> {
  const { readdir } = await import('node:fs/promises');
  const catalogDir = path.join(projectDir, 'i18n');
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      // A language's catalog under `i18n/` is translate's output, hash-recorded in its lock, and holds the
      // English placeholder's translation: `check` reports an edit there as made by hand. The English source is
      // the one a product edits; the caller re-runs translate.
      if (dir === catalogDir && entry.name.endsWith('.json') && entry.name !== 'en.json') continue;
      if (dir === catalogDir && entry.name === 'en.json') {
        await writeSourceCatalogCopy(abs);
        continue;
      }
      // (2) Website logo/favicon AND mobile app-icon/splash image files —
      // overwrite with distinct bytes so gco-doctor's template-content (hash)
      // match no longer fires. A 1×1 PNG / trivial SVG / `.ico` stub is enough —
      // gco-doctor checks identity, not validity.
      if (
        /^(logo|favicon|apple-touch-icon|web-app-manifest|icon\.png|splash-icon\.png)/.test(
          entry.name,
        )
      ) {
        await writeFile(
          abs,
          entry.name.endsWith('.svg')
            ? '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>\n'
            : `T3 non-template image placeholder for ${entry.name}\n`,
          'utf-8',
        );
        continue;
      }
      // (1) Text-token placeholders.
      if (/\.(astro|ts|tsx|toml|json|md|yaml|yml|webmanifest)$/.test(entry.name)) {
        let content: string;
        try {
          content = await readFile(abs, 'utf-8');
        } catch {
          continue;
        }
        const replaced = content
          // Theme color must be a real color value, not arbitrary prose.
          .replace(/__PLACEHOLDER_THEME_COLOR__/g, '#4f46e5')
          .replace(
            /__PLACEHOLDER_[A-Z_]+__/g,
            'A real production value for acceptance testing purposes here.',
          )
          // D1 database IDs: `placeholder-replace-with-<db>-actual-id`
          // locally, `placeholder-replace-with-{staging,production}-id` per
          // env; a D1 name may hold digits and `_`.
          .replace(/placeholder-replace-with-[a-z0-9_-]*id/g, 't3-acceptance-real-d1-database-id')
          // Mobile `app.config.ts` REPLACE_WITH_* markers (EAS project id in
          // extra.eas.projectId + updates.url; Sentry org/project).
          .replace(/REPLACE_WITH_EAS_PROJECT_ID/g, '00000000-0000-4000-8000-000000000000')
          .replace(/REPLACE_WITH_SENTRY_ORG/g, 't3-acceptance-org')
          .replace(/REPLACE_WITH_SENTRY_PROJECT/g, 't3-acceptance-project');
        if (replaced !== content) await writeFile(abs, replaced, 'utf-8');
      }
    }
  }
  await walk(projectDir);
}
