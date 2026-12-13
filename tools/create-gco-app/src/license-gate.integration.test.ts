/**
 * Licence-gate guard — the emitted `scan:osv` gate and the exception ledger it
 * reads are consistent with each other and with the scaffold catalog.
 *
 * The gate has three emitted parts and they fail independently:
 *
 *  - `scan:osv` in `package.json` carries the `--licenses=` allowlist, and the
 *    root `quality:local` chains it;
 *  - `osv-scanner.toml` carries a `[[PackageOverrides]]` ledger;
 *  - `.github/workflows/osv-scan.yml` runs it on every PR and push to `main`.
 *
 * The bug class this exists to prevent: the ledger's first-party block is
 * GENERATED from the `@galanov-and-co/*` entries in
 * `dependencies/pnpm/pnpm-workspace.yaml`, so publishing a new first-party
 * package (or dropping one) silently changes what a scaffolded project must
 * suppress. A hardcoded list — or a hardcoded COUNT — drifts from the catalog
 * without failing anything, and the first symptom is a scaffolded project whose
 * `scan:osv` is red on the day it is created. Every assertion below therefore
 * derives BOTH sides and diffs the name SETS: the catalog is re-parsed from its
 * own YAML here, independently of the render path the template takes.
 *
 * Why the whole catalog and not the packages a given project installs: no
 * "packages this project uses" set exists anywhere in the scaffolder (root deps
 * are hardcoded in `templates/root/package.json.eta`, component deps live per
 * component template, and `create.ts` renders `.eta` files in a generic
 * directory walk with no access to their union). The catalog is that union and
 * is already kept current. Over-emitting is free — an override naming a package
 * absent from the graph is inert, producing no error, no warning, and no output
 * — and it is what makes `add` safe: `add` re-renders component templates and
 * workflows but NOT root `osv-scanner.toml`, so a per-component ledger would
 * leave a project that gained a website later with uncovered packages and a
 * red gate. The create/add equivalence test below pins that property.
 *
 * `osv-scanner.toml` used to be a static file and is now `.eta`, which puts
 * TOML validity in the blast radius of a template edit: a stray tag emits a file
 * osv-scanner rejects outright, and a rejected config means EVERY override stops
 * applying at once. The ledger is therefore parsed, not string-matched.
 *
 * The sharpest edge in that file is `effectiveUntil`. Unquoted it is an RFC 3339
 * timestamp; QUOTED it takes the entire config down with it (`cannot parse "" as
 * "T"`), on a repo where every other entry was correct. smol-toml surfaces the
 * difference in the parsed type — a real date, or a string — so the quoted form
 * is caught here rather than in a scan.
 *
 * These are template reads plus in-process scaffolds, so they belong in the
 * DEFAULT vitest config (`src/**`), which `pnpm -r --workspace-concurrency=1 --if-present run test` runs
 * in devkit CI. They do NOT prove the ledger actually suppresses anything: the
 * scan skips `link:`-resolved packages, so only a `--published` scaffold can.
 */

import { rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { createProject } from './create.js';
import { addComponent } from './add.js';
import { readLedger } from '../scripts/check-override-firing.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, '..');
const CATALOG_SOURCE = path.join(
  PKG_ROOT,
  'dependencies',
  'pnpm',
  'pnpm-workspace.yaml',
);

const FIRST_PARTY_SCOPE = '@galanov-and-co/';

/**
 * The allowlist, byte-identical to `portfolio/rules/devops/licenses.md` §1. Written
 * out here rather than extracted from the template so a silent narrowing of the
 * emitted string fails instead of asserting itself. Comma-separated, no spaces.
 */
const LICENSE_ALLOWLIST =
  'MIT,MIT-0,Apache-2.0,ISC,BSD-2-Clause,BSD-3-Clause,0BSD,BlueOak-1.0.0,CC0-1.0,Unlicense,Python-2.0,PSF-2.0,MPL-2.0,LGPL-3.0-or-later,OFL-1.1,FSL-1.1-ALv2';

/** The exact markers `portfolio/rules/devops/licenses.md` §6 mandates. */
const BEGIN_MARKER =
  '# --- BEGIN template-managed overrides (generated first-party + baseline; do not hand-edit) ---';
const END_MARKER =
  '# --- END template-managed overrides. Hand-authored entries below. ---';

// Isolation: createProject seeds the wiki when a checkout is reachable, and the
// GCO_WIKI_PATH fallback would point at the developer's REAL corpus. Unset it for
// the whole file so these scaffolds never pollute the authoritative wiki.
const SAVED_GCO_WIKI_PATH = process.env['GCO_WIKI_PATH'];
beforeAll(() => {
  delete process.env['GCO_WIKI_PATH'];
});
afterAll(() => {
  if (SAVED_GCO_WIKI_PATH === undefined) delete process.env['GCO_WIKI_PATH'];
  else process.env['GCO_WIKI_PATH'] = SAVED_GCO_WIKI_PATH;
});

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })),
  );
});

function makeTargetDir(): string {
  return path.join(
    tmpdir(),
    `cga-license-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

interface PackageOverride {
  name?: unknown;
  version?: unknown;
  ecosystem?: unknown;
  reason?: unknown;
  effectiveUntil?: unknown;
  license?: { ignore?: unknown; override?: unknown };
}

/**
 * Re-derive the first-party name set straight from the catalog YAML — the
 * generator's own source, read here through a different path so the two can
 * disagree. Covers the named catalogs (`catalogs:`) as well as the default one,
 * so a first-party package pinned into the mobile catalog is not silently
 * exempt from the ledger.
 */
async function readCatalogFirstPartyNames(): Promise<string[]> {
  const parsed = parseYaml(await readFile(CATALOG_SOURCE, 'utf-8')) as {
    catalog?: Record<string, string>;
    catalogs?: Record<string, Record<string, string>>;
  };

  const every = [parsed.catalog ?? {}, ...Object.values(parsed.catalogs ?? {})];

  return [...new Set(every.flatMap((entry) => Object.keys(entry)))]
    .filter((name) => name.startsWith(FIRST_PARTY_SCOPE))
    .sort();
}

async function readOverrides(projectRoot: string): Promise<PackageOverride[]> {
  const raw = await readFile(path.join(projectRoot, 'osv-scanner.toml'), 'utf-8');
  const parsed = parseToml(raw) as { PackageOverrides?: PackageOverride[] };
  return parsed.PackageOverrides ?? [];
}

async function scaffold(
  targetDir: string,
  components: Parameters<typeof createProject>[0]['components'],
): Promise<void> {
  await createProject({
    projectName: 'my-product',
    org: 'test-org',
    domain: 'my-product.dev',
    targetDir,
    components,
    databases: {},
    install: false,
    git: false,
  });
}

/**
 * From v2.4.0 osv-scanner reports Go stdlib advisories only when
 * `osv-scanner.toml` sets a top-level `ScanGoModVersion = true`. Without it, a
 * pin bump stays green while every stdlib advisory disappears.
 *
 * Reads the pin from `<root>/package.json`'s `scan:osv` and parses
 * `<root>/osv-scanner.toml`; at v2.4.0 or later the key must be top-level `true`.
 */
async function expectScanGoModVersionWhereNeeded(root: string): Promise<void> {
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf-8')) as {
    scripts: Record<string, string>;
  };
  const pin = /ghcr\.io\/google\/osv-scanner:v(\d+)\.(\d+)\.(\d+)/.exec(
    pkg.scripts['scan:osv'] ?? '',
  );
  expect(pin, 'scan:osv must pin ghcr.io/google/osv-scanner:vX.Y.Z').not.toBeNull();
  const [major, minor] = [Number(pin?.[1]), Number(pin?.[2])];
  const needsKey = major > 2 || (major === 2 && minor >= 4);

  const ledger = parseToml(await readFile(path.join(root, 'osv-scanner.toml'), 'utf-8')) as {
    ScanGoModVersion?: unknown;
  };

  expect(
    !needsKey || ledger.ScanGoModVersion === true,
    `scan:osv pins osv-scanner v${major}.${minor}.x. ` +
      'From v2.4.0 osv-scanner skips the Go stdlib version in go.mod unless ' +
      'ScanGoModVersion = true, so every Go stdlib advisory is silently dropped and ' +
      'the stdlib licence override never fires. Set `ScanGoModVersion = true` at ' +
      "the top of templates/root/osv-scanner.toml.eta and of gco-devkit's root " +
      'osv-scanner.toml, above the first table.',
  ).toBe(true);
}

// ─── The generated first-party ledger ────────────────────────────────────────

describe('osv-scanner.toml — generated first-party ledger', () => {
  it('renders exactly the catalog\'s @galanov-and-co/* name set — no more, no less', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, {});

    const catalogNames = await readCatalogFirstPartyNames();
    const renderedNames = (await readOverrides(targetDir))
      .map((entry) => String(entry.name))
      .filter((name) => name.startsWith(FIRST_PARTY_SCOPE))
      .sort();

    // Set diff, deliberately not a count: the catalog moves — removing
    // @galanov-and-co/license-check from it took this 15 -> 14 with no edit
    // here — and the generator must follow it. A count would pass on a swap.
    const missing = catalogNames.filter((n) => !renderedNames.includes(n));
    const extra = renderedNames.filter((n) => !catalogNames.includes(n));

    expect(
      missing,
      `catalog entries with no [[PackageOverrides]] block — these packages fail scan:osv on a fresh scaffold`,
    ).toEqual([]);
    expect(
      extra,
      `[[PackageOverrides]] blocks naming packages absent from the catalog — inert, but a sign the generator is not reading the catalog`,
    ).toEqual([]);
    expect(renderedNames).toEqual(catalogNames);

    // Guards the guard: an empty catalog read would make the diff above pass
    // vacuously in both directions.
    expect(catalogNames.length).toBeGreaterThan(0);
  });

  it('suppresses first-party packages by ignore, with no expiry', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, {});

    const firstParty = (await readOverrides(targetDir)).filter((entry) =>
      String(entry.name).startsWith(FIRST_PARTY_SCOPE),
    );

    // No-op proof: an empty set would satisfy every assertion in the loop.
    expect(firstParty.length).toBe((await readCatalogFirstPartyNames()).length);
    expect(firstParty.length).toBeGreaterThan(0);

    for (const entry of firstParty) {
      // No truthful permissive SPDX identifier exists to override these to —
      // the honest form is an ignore whose reason names the cause.
      expect(entry.license?.ignore, `${String(entry.name)}`).toBe(true);
      expect(entry.license?.override, `${String(entry.name)}`).toBeUndefined();
      // A private-registry UNKNOWN can never resolve, so an expiry here is a
      // scheduled future build break with no question behind it.
      expect(entry.effectiveUntil, `${String(entry.name)}`).toBeUndefined();
    }
  });
});

// ─── Ledger shape ────────────────────────────────────────────────────────────

describe('osv-scanner.toml — ledger shape', () => {
  // The scaffold makes this the file's slowest test, and a loaded CI runner stretches it: at vitest's 60 s
  // default it timed out twice (64.3 s and 63.0 s) in 43 create-gco-app-2 shard jobs 2026-12-06..08; the other 41
  // passed, max 54.8 s. Budget: 2 x the 64.3 s timeout, rounded up to the next 5 s.
  const ledgerShapeTimeout = 130_000;

  it('parses as TOML and carries the boundary markers once each, in order', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { website: ['main'], worker: ['api'] });

    const raw = await readFile(
      path.join(targetDir, 'osv-scanner.toml'),
      'utf-8',
    );

    // Invalid TOML is the main risk of the .eta conversion, and osv-scanner
    // rejects the WHOLE file rather than the bad entry — every override in it
    // stops applying at once.
    expect(() => parseToml(raw)).not.toThrow();

    const beginAt = raw.indexOf(BEGIN_MARKER);
    const endAt = raw.indexOf(END_MARKER);

    expect(beginAt, 'BEGIN marker missing').toBeGreaterThanOrEqual(0);
    expect(endAt, 'END marker missing').toBeGreaterThan(beginAt);
    expect(raw.indexOf(BEGIN_MARKER, beginAt + 1), 'BEGIN marker duplicated').toBe(-1);
    expect(raw.indexOf(END_MARKER, endAt + 1), 'END marker duplicated').toBe(-1);

    // The ledger checks assert "every hand-authored override fired a line" against
    // the region BELOW the marker. A generated entry that leaked below it would
    // make that assertion fail on a correct migration. Commented-out guidance
    // below the marker is not an entry — match only active table headers.
    const activeEntries = (region: string): number =>
      region.split('\n').filter((line) => line.trimStart().startsWith('[[PackageOverrides]]'))
        .length;

    expect(
      activeEntries(raw.slice(endAt)),
      'a generated entry sits below the END marker, in the hand-authored region',
    ).toBe(0);
    // Every entry the parser sees is inside the region — nothing escapes it.
    expect(
      activeEntries(raw.slice(beginAt, endAt)),
      'the template-managed region does not hold every emitted entry',
    ).toBe((await readOverrides(targetDir)).length);
  }, ledgerShapeTimeout);

  it('holds every entry to the portfolio exception shape', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { website: ['main'], go: ['svc'] });

    const overrides = await readOverrides(targetDir);
    expect(overrides.length).toBeGreaterThan(0);

    const names = overrides.map((entry) => String(entry.name));
    expect(new Set(names).size, `duplicate entry names: ${names.join(', ')}`).toBe(
      names.length,
    );

    for (const entry of overrides) {
      const label = String(entry.name);

      expect(typeof entry.name, label).toBe('string');
      expect(label.length, label).toBeGreaterThan(0);

      // "false positive" with no cause is not a reason.
      expect(typeof entry.reason, `${label}: missing reason`).toBe('string');
      expect(String(entry.reason).length, `${label}: empty reason`).toBeGreaterThan(20);

      // Exactly one of ignore / override — an entry carrying both is ambiguous.
      const hasIgnore = entry.license?.ignore === true;
      const hasOverride = Array.isArray(entry.license?.override);
      expect(
        hasIgnore !== hasOverride,
        `${label}: needs exactly one of license.ignore / license.override`,
      ).toBe(true);

      // The name match is sufficient; `ecosystem` is omitted portfolio-wide so
      // one shape works for npm and Go alike.
      expect(entry.ecosystem, `${label}: ecosystem must be omitted`).toBeUndefined();

      // Omitting `version` is what lets one entry cover a package resolved at
      // two versions in the same graph.
      expect(entry.version, `${label}: version must be omitted`).toBeUndefined();

      // Rule §4 mandates key order. smol-toml preserves insertion order, so the
      // emitted order is readable straight off the parse. One shape in every
      // repo is what makes the ledger skimmable and diffable across four of them.
      expect(
        Object.keys(entry),
        `${label}: keys must appear in rule §4 order`,
      ).toEqual(['name', 'license', 'reason']);

      // No quoted-date guard here on purpose: the key-order assertion above
      // already forbids an `effectiveUntil` key in this region entirely, so a
      // guard below it could never run. The next test asserts that absence
      // directly, which is the stronger claim.
    }
  });

  it('puts no effectiveUntil anywhere in the template-managed region', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { website: ['main'], go: ['svc'], mobile: ['app'] });

    // Companion to the quoted-date guard above, and the stronger invariant: in
    // this region an expiry is wrong even when correctly written.
    //
    // An expiry is a prompt to re-examine an exception, and it only means
    // anything if whoever hits it can act. A scaffolded project cannot: the rule
    // forbids editing this region, and no channel pulls a corrected template
    // into an already-scaffolded repo. A date here takes every project ever
    // scaffolded red on the same day, for a question only devkit can answer.
    // The region is re-examined by re-adjudication plus the override-fired
    // signal instead. `effectiveUntil` belongs below the marker, where the repo
    // owning the exception can act on the lapse.
    // Region membership comes from the checker's own splitter, so "template-
    // managed" has exactly one definition across the test and the tool.
    const raw = await readFile(path.join(targetDir, 'osv-scanner.toml'), 'utf-8');
    const managed = new Set(
      readLedger(raw)
        .filter((entry) => entry.region !== 'hand-authored')
        .map((entry) => entry.name),
    );

    const dated = (await readOverrides(targetDir))
      .filter((entry) => entry.effectiveUntil !== undefined)
      .map((entry) => String(entry.name))
      .filter((name) => managed.has(name));

    expect(
      dated,
      'template-managed entries must not carry effectiveUntil — a scaffolded project cannot act on the lapse',
    ).toEqual([]);

    // No-op proof: an empty region would satisfy the assertion above.
    expect(managed.size).toBe((await readOverrides(targetDir)).length);
    expect(managed.size).toBeGreaterThan(0);
  });

  it('overrides only to identifiers the allowlist actually permits', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { go: ['svc'], mobile: ['app'] });

    const allowed = new Set(LICENSE_ALLOWLIST.split(','));
    const overrideEntries = (await readOverrides(targetDir)).filter((entry) =>
      Array.isArray(entry.license?.override),
    );

    // No-op proof: `continue`-ing past every entry would satisfy this silently.
    expect(
      overrideEntries.length,
      'no license.override entries at all — this test would prove nothing',
    ).toBeGreaterThan(0);

    for (const entry of overrideEntries) {
      const replacement = entry.license?.override as unknown[];

      expect(replacement.length, `${String(entry.name)}`).toBeGreaterThan(0);
      for (const spdx of replacement) {
        // An override to a disallowed identifier still fails the gate — the
        // entry looks like policy and suppresses nothing.
        expect(
          allowed.has(String(spdx)),
          `${String(entry.name)}: overrides to "${String(spdx)}", which is not on the allowlist`,
        ).toBe(true);
      }
    }
  });
});

// ─── create / add equivalence ────────────────────────────────────────────────

describe('osv-scanner.toml — create and add emit the same ledger', () => {
  it('leaves a root-only project fully covered after adding a component', async () => {
    const addedDir = makeTargetDir();
    const createdDir = makeTargetDir();
    tempDirs.push(addedDir, createdDir);

    // Root-only, then grow it.
    await scaffold(addedDir, {});
    const beforeAdd = await readFile(
      path.join(addedDir, 'osv-scanner.toml'),
      'utf-8',
    );
    await addComponent('website', 'main', {
      projectRoot: addedDir,
      skipInstall: true,
    });
    const afterAdd = await readFile(
      path.join(addedDir, 'osv-scanner.toml'),
      'utf-8',
    );

    // Scaffolded with the component from the start.
    await scaffold(createdDir, { website: ['main'] });
    const created = await readFile(
      path.join(createdDir, 'osv-scanner.toml'),
      'utf-8',
    );

    // `add` does not re-render root `osv-scanner.toml`. Sourcing the ledger
    // from the catalog rather than the selected components is what makes that
    // safe — the two paths converge because neither depends on the component
    // set. Were it per-component, this project would now carry a website's
    // first-party packages with no overrides and a red `scan:osv`.
    expect(afterAdd).toBe(beforeAdd);
    expect(afterAdd).toBe(created);
  });
});

// ─── The emitted gate ────────────────────────────────────────────────────────

describe('scan:osv — the emitted gate', () => {
  it('carries the allowlist and is chained into quality:local', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { website: ['main'] });

    const pkg = JSON.parse(
      await readFile(path.join(targetDir, 'package.json'), 'utf-8'),
    ) as { scripts: Record<string, string> };

    const scanOsv = pkg.scripts['scan:osv'];
    expect(scanOsv).toBeDefined();
    expect(scanOsv).toContain(`--licenses="${LICENSE_ALLOWLIST}"`);
    // Never `latest` — the scan must be reproducible CI <-> local.
    expect(scanOsv).toMatch(/ghcr\.io\/google\/osv-scanner:v\d+\.\d+\.\d+/);
    expect(scanOsv).not.toContain('osv-scanner:latest');
    // Go call analysis (govulncheck) stays off. It downgrades an advisory it finds
    // no call path to as uncalled, which never fails the scan, so on a go.mod with
    // no Go packages of its own (create-gco-app's dependencies/go) every advisory
    // vanished under v2.3.8. From v2.7.1 govulncheck errors on such a module and
    // the scan exits 127 even when the advisory is ignored. Off, every Go advisory
    // fails until fixed or ignored, the same as every npm advisory.
    expect(scanOsv).toContain(' scan --recursive ./ --no-call-analysis=go ');

    // A gate nobody runs locally is found broken in CI. `quality:local` fans
    // out across workspaces recursively, and the scan is appended LAST on
    // purpose: an offline developer still gets every workspace gate before the
    // one network-dependent step fails. The emitted README promises exactly
    // that, so pin the position — `toContain` would stay green through a
    // reorder that breaks the promise.
    expect(pkg.scripts['quality:local']).toMatch(/&&\s*pnpm scan:osv$/);
  });

  /**
   * osv-scanner v2.4.0 stopped scanning the stdlib version from `go.mod` unless
   * the config sets `ScanGoModVersion = true`. Without it a bump of the image pin
   * stays green while every Go stdlib advisory disappears: measured on a go.mod at
   * `go 1.26.2`, v2.3.8 reports 21 stdlib advisories and v2.7.0 reports none, and
   * the baseline `stdlib` licence override stops firing.
   *
   * Read from the RENDERED ledger with a TOML parser, not by grepping the
   * template: the key is top-level only. Placed after the first table header it
   * parses into that table, and v2.7.0 then rejects the whole file
   * (`unknown keys in config file: PackageOverrides.ScanGoModVersion`).
   */
  it('turns on ScanGoModVersion whenever the pinned osv-scanner is v2.4.0 or later', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, { website: ['main'] });

    await expectScanGoModVersionWhereNeeded(targetDir);
  });

  /**
   * gco-devkit's OWN root `package.json` is a declaration site in the table
   * `portfolio/rules/devops/licenses.md` §1 lists, and until this test it had NO
   * guard of any kind.
   *
   * The rule is explicit that there is no propagation channel in either
   * direction — the template is the source of truth and every other site is a
   * hand-maintained copy — so an allowlist edit that updates the template and
   * forgets this repo's own copy leaves gco-devkit enforcing a policy its own
   * corpus no longer states, and nothing fails. That is exactly what happened
   * to all three devkit sites when `OFL-1.1` was approved and only gco-wiki
   * was updated.
   *
   * WHY A TEST RATHER THAN A LINT RULE. No devkit workflow invokes eslint, so a
   * lint rule here would enforce nothing on a PR. This file is in the default
   * vitest config, which devkit CI runs.
   *
   * ⚠ IT READS THE REPO ROOT FROM A PACKAGE'S TEST, which is unusual and
   * deliberate: this is the only suite CI runs that knows what the allowlist is
   * supposed to be, and a guard placed where nothing runs it is not a guard.
   */
  it('gco-devkit’s OWN root package.json carries the identical allowlist', async () => {
    const repoRoot = path.resolve(PKG_ROOT, '..', '..');
    const pkg = JSON.parse(
      await readFile(path.join(repoRoot, 'package.json'), 'utf-8'),
    ) as { name?: string; scripts: Record<string, string> };

    // Prove the file read is the one intended — a wrong path that happened to
    // resolve to another package.json would make the assertions below vacuous.
    expect(pkg.name).toBe('gco-devkit');

    const scanOsv = pkg.scripts['scan:osv'];
    expect(scanOsv).toBeDefined();
    expect(scanOsv).toContain(`--licenses="${LICENSE_ALLOWLIST}"`);
    expect(scanOsv).toMatch(/ghcr\.io\/google\/osv-scanner:v\d+\.\d+\.\d+/);
    expect(scanOsv).not.toContain('osv-scanner:latest');
    expect(scanOsv).toContain(' scan --recursive ./ --no-call-analysis=go ');
    // devkit's root ledger is hand-maintained and carries a Go baseline entry, so
    // it needs the key on the same terms as the template.
    await expectScanGoModVersionWhereNeeded(repoRoot);

    // §2: gco-devkit does NOT chain the scan into any gate — the licence half
    // resolves over the network and every chained gate here stays offline-capable.
    expect(pkg.scripts['quality:local']).toBeDefined();
  });
});

// ─── The workflow trigger ────────────────────────────────────────────────────

describe('osv-scan.yml — trigger surface', () => {
  it('runs on every PR and push to main, unfiltered, plus the weekly cron', async () => {
    const targetDir = makeTargetDir();
    tempDirs.push(targetDir);
    await scaffold(targetDir, {
      website: ['main'],
      worker: ['api'],
      go: ['svc'],
    });

    const workflow = await readFile(
      path.join(targetDir, '.github', 'workflows', 'osv-scan.yml'),
      'utf-8',
    );

    const triggers = parseYaml(workflow) as {
      on?: Record<string, { branches?: string[]; paths?: string[] } | null>;
    };
    // `on` is YAML 1.1's boolean `y`/`yes` family in some parsers; the `yaml`
    // package used here keeps it a string key, which is what the rest reads.
    const on = triggers.on ?? {};

    expect(Object.keys(on).sort()).toEqual([
      'pull_request',
      'push',
      'schedule',
      'workflow_dispatch',
    ]);

    for (const event of ['pull_request', 'push'] as const) {
      expect(on[event]?.branches, `${event}: must target main`).toEqual(['main']);
      // A paths filter has to enumerate every ecosystem's lockfile and silently
      // stops scanning the ones it misses — `go.mod` and the mobile lockfile
      // were both absent from the filter this replaced.
      expect(
        on[event]?.paths,
        `${event}: carries a paths filter, so changes outside it go unscanned`,
      ).toBeUndefined();
    }

    // `push` is not redundant with `pull_request`: a repo without branch
    // protection takes direct pushes, which no PR trigger ever sees.
    expect(workflow).toContain('cron:');
    expect(workflow).toContain(
      'galanov-and-co/gco-devkit/.github/workflows/gco-osv-scan.yml@v1',
    );
  });
});
