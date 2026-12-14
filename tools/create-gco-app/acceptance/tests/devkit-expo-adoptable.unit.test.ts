/**
 * UNIT — the adoptable-SDK notifier: every pure function, and the shape of the reusable
 * workflow and composite action that deliver them.
 *
 * WHY THIS IS A UNIT TEST AND NOT AN ACCEPTANCE ONE. Nothing here generates, installs or
 * reads a scaffold. Every assertion either reads `DEVKIT_ROOT` — devkit's own
 * `.github/**` — or exercises the notifier against a COMMITTED fixture. Per
 * `devkit/how-to/update-acceptance-suite.md`, a test that never reads a generated
 * scaffold belongs in a `*.unit.test.ts`, where the default `pnpm test` gates it on
 * every PR.
 *
 * `harness/devkit-root.js` is imported DIRECTLY, never through `harness/index.js`: the
 * barrel pulls `capabilities`, `shared-scaffolds` and `live-stack` into the default
 * `pnpm test` graph, under a run that declares no `GCO_ACCEPTANCE_CAPS`.
 *
 * The script is loaded through a computed `import()` rather than a static specifier: it
 * is a dependency-free `.mjs` that deliberately sits outside every package's TypeScript
 * graph, and giving it a `.d.ts` would put a build artefact between the notifier and the
 * code it runs. Same construction as `devkit-issue-reference.unit.test.ts`.
 *
 * ═══ EVERY TIME-DEPENDENT ROW PASSES AN EXPLICIT `nowMs`. ═══
 *
 * There is no "today" row anywhere in this file, and that is a hard rule rather than a
 * preference: an age stated without its instant expires. A wall-clock row either bakes
 * in the clock and flaps as the registry publishes, or is untestable. Every boundary
 * below is a named constant carrying the instant it was measured at.
 *
 * REGISTRY MEASUREMENT PROVENANCE. The committed fixture is a trim of the live `expo`
 * packument fetched from `https://registry.npmjs.org/expo` at **2026-08-21T18:48:50Z**.
 * `npm view expo time --json` returns an ARRAY whose index `[0]` is the time map — a
 * shape that has misled every hand-derivation of these numbers, so they were taken from
 * the packument itself. The three boundaries this suite is built on:
 *
 *     expo@57.0.13  published 2026-08-14T14:25:27.591Z  → adoptable 2026-08-22T14:25:27.591Z
 *     expo@57.0.14  published 2026-08-17T10:48:33.098Z  → adoptable 2026-08-25T10:48:33.098Z
 *     expo@57.0.15  published 2026-08-20T10:50:11.540Z  → adoptable 2026-08-28T10:50:11.540Z
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT, PACKAGE_ROOT } from '../harness/devkit-root.js';
import { asRecord } from '../harness/reusable-contract.js';
import {
  EXPO_ADOPTABLE_ACTION_DIR as ACTION_DIR,
  EXPO_ADOPTABLE_SCRIPT as SCRIPT,
  exitCodeOf,
  expoAdoptable,
  type Packument,
  type RenderedIssue,
} from '../harness/expo-adoptable.js';

const REUSABLE = path.join(DEVKIT_ROOT, '.github/workflows/gco-mobile-expo-adoptable.yml');
const FIXTURES = path.join(PACKAGE_ROOT, 'acceptance/fixtures/expo-adoptable');

const {
  ADOPTION_MIN_AGE_DAYS,
  EXIT_DID_NOT_RUN,
  LIVENESS_MAX_AGE_MS,
  REGISTRY_URL,
  checkScheduleLiveness,
  compareVersions,
  parseMarker,
  readCatalogPin,
  renderIssue,
  reconcile,
  selectCandidates,
  unquoteScalar,
} = expoAdoptable;

/**
 * The reusable's own name and its job's name. GitHub composes a reusable-caller check's
 * context as `<caller job id> / <reusable job name>`, and although this workflow is not
 * a required check anywhere (it is scheduled, not `pull_request`-triggered), the pair is
 * pinned here so a rename is a deliberate act rather than a drive-by.
 */
const REUSABLE_FILE = 'gco-mobile-expo-adoptable.yml';
const REUSABLE_JOB_KEY = 'expo-adoptable';

/** `expo@57.0.13` published + 8 days, to the millisecond. */
const V13_ADOPTABLE_MS = Date.parse('2026-08-22T14:25:27.591Z');
/** `expo@57.0.14` published + 8 days. */
const V14_ADOPTABLE_MS = Date.parse('2026-08-25T10:48:33.098Z');
/** `expo@57.0.15` published + 8 days. */
const V15_ADOPTABLE_MS = Date.parse('2026-08-28T10:50:11.540Z');

let cachedPackument: Packument | undefined;
async function packument(): Promise<Packument> {
  cachedPackument ??= JSON.parse(
    await readFile(path.join(FIXTURES, 'expo-packument.trimmed.json'), 'utf8'),
  ) as Packument;
  return cachedPackument;
}

async function fixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES, name), 'utf8');
}

// ═══════════════════════════════════════════════════════════════════════════
// The fixture itself
// ═══════════════════════════════════════════════════════════════════════════

describe('the committed packument fixture', () => {
  it('is a faithful trim: the three dated boundaries and the tombstones survive', async () => {
    const doc = await packument();

    // THE CORRUPTION TRIPWIRE. If the fixture is regenerated, hand-edited or truncated
    // and this instant moves, every maturity row below becomes meaningless — so the
    // fixture asserts its own provenance before anything reads it.
    expect(doc.time['57.0.15']).toBe('2026-08-20T10:50:11.540Z');
    expect(doc.time['57.0.14']).toBe('2026-08-17T10:48:33.098Z');
    expect(doc.time['57.0.13']).toBe('2026-08-14T14:25:27.591Z');
    expect(doc.time['57.0.12']).toBe('2026-08-10T15:43:36.503Z');

    // TOMBSTONES: present in `time`, ABSENT from `versions`. These are real — they are
    // `expo`'s own unpublished versions — and they are why the selector iterates
    // `versions` and never `time`.
    for (const tombstone of ['18.0.4-alpha.1', '18.0.7', '34.0.0']) {
      expect(doc.time[tombstone], `${tombstone} must remain a tombstone`).toBeDefined();
      expect(doc.versions[tombstone]).toBeUndefined();
    }

    // The canary that an earlier, looser selector picked: semver-greater than every 57
    // release, and old enough to clear an 8-day threshold at any instant this suite uses.
    expect(doc.time['58.0.0-canary-20260812-27f94d4']).toBe('2026-08-12T13:41:02.162Z');

    // The one deprecated STABLE version in `expo`'s whole history, kept so the
    // `deprecated` filter has a real subject rather than a fabricated one.
    expect(doc.versions['18.0.8']?.deprecated).toBeDefined();

    // A back-published old-line patch: `55.0.29` was published AFTER the 57 line opened.
    expect(Date.parse(doc.time['55.0.29']!)).toBeGreaterThan(Date.parse(doc.time['57.0.9']!));

    expect(Object.keys(doc.versions).length).toBeGreaterThan(40);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// readCatalogPin
// ═══════════════════════════════════════════════════════════════════════════

describe('readCatalogPin — block-scoped, comment-skipping, fail-closed', () => {
  it('reads the pin past the decoy a grep would hit first', async () => {
    const text = await fixture('nightale-shaped.pnpm-workspace.yaml');

    // THE DEFECT THIS EXISTS TO PREVENT, asserted directly: the first line containing
    // the substring `expo` is not the pin, and is not even in the catalogs block.
    const firstExpoLine = text.split('\n').findIndex((line) => line.includes('expo')) + 1;
    const pin = readCatalogPin({ text, catalogName: 'mobile' });
    expect(pin.version).toBe('57.0.12');
    expect(pin.line).toBeGreaterThan(firstExpoLine);
    expect(text.split('\n')[firstExpoLine - 1]).not.toContain("expo:");
  });

  it('agrees with the real `yaml` package on every block-style file devkit ships', async () => {

    // nightale's OWN file cannot be read from here — it is a separate repository and is
    // never checked out in devkit's CI — so the cross-check runs against the two real
    // block-style workspace files this repository does have, plus the fixture that
    // reproduces nightale's measured shape.
    const files = [
      path.join(FIXTURES, 'nightale-shaped.pnpm-workspace.yaml'),
      path.join(PACKAGE_ROOT, 'dependencies/pnpm/pnpm-workspace.yaml'),
    ];

    for (const file of files) {
      const text = await readFile(file, 'utf8');
      const parsed = asRecord(parseYaml(text));
      const catalogs = asRecord(parsed?.['catalogs']) ?? {};

      // The catalog NAME is derived, never spelled: this file's Expo catalog is renamed
      // from `mobile` to `expo` by a later phase of the same plan, and a hard-coded name
      // here would make this cross-check a casualty of that rename rather than a guard
      // that survives it.
      const named = Object.entries(catalogs).find(
        ([, entries]) => asRecord(entries)?.['expo'] !== undefined,
      );
      expect(named, `${file}: no named catalog carries an \`expo\` key`).toBeDefined();

      const [catalogName, entries] = named!;
      const byYaml = String(asRecord(entries)?.['expo']);
      const byHand = readCatalogPin({ text, catalogName }).version;
      expect(byHand, `${file}: the hand reader disagrees with \`yaml\``).toBe(byYaml);
    }
  });

  it('REFUSES a flow-style file that the `yaml` package reads happily', async () => {
    const text = await fixture('flow-style.pnpm-workspace.yaml');

    // The negative half of the cross-check. `yaml` succeeds, so the refusal is a
    // deliberate capability boundary and not a parser bug — assert both directions.
    const flowCatalogs = asRecord(asRecord(parseYaml(text))?.['catalogs']);
    expect(String(asRecord(flowCatalogs?.['mobile'])?.['expo'])).toBe('57.0.12');
    expect(() => readCatalogPin({ text, catalogName: 'mobile' })).toThrowError(
      /flow-style|inline/,
    );
    try {
      readCatalogPin({ text, catalogName: 'mobile' });
    } catch (error) {
      expect(exitCodeOf(error)).toBe(EXIT_DID_NOT_RUN);
    }
  });

  it('strips a trailing comment without eating the value, and never mid-value', () => {

    // The measured parse gap: a trailing `# comment` captured INTO the entry value
    // produces a message that reads like a security violation rather than a comment.
    const text = [
      'catalogs:',
      '  expo:',
      "    expo: '57.0.12' # 57.0.13 is not adoptable until 2026-08-22",
      '',
    ].join('\n');
    expect(readCatalogPin({ text, catalogName: 'expo' }).version).toBe('57.0.12');

    // Unquoted: the comment starts at ` #`, never at a bare `#`, which is legal mid-scalar.
    expect(unquoteScalar('57.0.12   # trailing')).toBe('57.0.12');
    expect(unquoteScalar('  57.0.12')).toBe('57.0.12');
    expect(unquoteScalar('"57.0.12" # trailing')).toBe('57.0.12');
  });

  const refusals: [string, string, string, RegExp][] = [
    [
      'no catalogs block at all',
      'packages:\n  - app\ncatalog:\n  expo: 57.0.12\n',
      'expo',
      /no top-level `catalogs:` key/,
    ],
    [
      'two catalogs blocks — refusing to guess which one pnpm honours',
      'catalogs:\n  expo:\n    expo: 57.0.12\ncatalogs:\n  expo:\n    expo: 57.0.13\n',
      'expo',
      /2 top-level `catalogs:` keys/,
    ],
    [
      'no catalog by that name — never falls through to a sibling catalog',
      'catalogs:\n  tooling:\n    eslint: ^9.0.0\n',
      'expo',
      /declares no catalog named `expo`/,
    ],
    [
      'no expo key in the named catalog',
      'catalogs:\n  expo:\n    expo-router: ~57.0.4\n    react: 19.2.3\n',
      'expo',
      /declares no `expo` entry/,
    ],
    [
      'two expo keys — the first-match-wins gap',
      "catalogs:\n  expo:\n    expo: '57.0.12'\n    expo-router: '~57.0.4'\n    expo: '57.0.15'\n",
      'expo',
      /declares `expo` 2 times/,
    ],
    [
      'a RANGE, which voids the whole premise',
      "catalogs:\n  expo:\n    expo: '~57.0.12'\n",
      'expo',
      /not an exact x\.y\.z version/,
    ],
    [
      'a caret range',
      'catalogs:\n  expo:\n    expo: ^57.0.12\n',
      'expo',
      /not an exact x\.y\.z version/,
    ],
    ['an empty file', '   \n', 'expo', /empty or unreadable/],
  ];

  it.each(refusals)('refuses %s', (_label, text, catalogName, message) => {
    expect(() => readCatalogPin({ text, catalogName })).toThrowError(message);
    try {
      readCatalogPin({ text, catalogName });
    } catch (error) {
      // EVERY refusal is a `did not run`, never a `ran and found nothing`.
      expect(exitCodeOf(error)).toBe(EXIT_DID_NOT_RUN);
    }
  });

  it('skips comment and blank lines when walking the block, not just when reading a value', () => {
    const text = [
      'catalogs:',
      '',
      '  # the frozen Expo catalog',
      '  expo:',
      '',
      '    # derived from the SDK manifest',
      '',
      "    expo: '57.0.12'",
      '',
      'minimumReleaseAge: 10080',
    ].join('\n');
    expect(readCatalogPin({ text, catalogName: 'expo' }).version).toBe('57.0.12');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// selectCandidates
// ═══════════════════════════════════════════════════════════════════════════

describe('selectCandidates — the whole table, every row with an explicit nowMs', () => {
  it('is SILENT one millisecond before 57.0.13 matures, and fires AT that instant', async () => {
    const doc = await packument();

    const before = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V13_ADOPTABLE_MS - 1 });
    expect(before.patch).toBeNull();
    expect(before.major).toBeNull();
    expect(before.adoptable).toBe(false);

    const at = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V13_ADOPTABLE_MS });
    expect(at.patch).toBe('57.0.13');
    expect(at.adoptable).toBe(true);
  });

  it('picks the NEWEST mature patch, not the newest patch', async () => {
    const doc = await packument();

    // At 57.0.14's instant, 57.0.15 exists and is newer but is only 5 days old.
    const mid = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V14_ADOPTABLE_MS });
    expect(mid.patch).toBe('57.0.14');

    const late = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V15_ADOPTABLE_MS });
    expect(late.patch).toBe('57.0.15');
  });

  it('compares numerically per component — lexically 57.0.9 outranks 57.0.15', async () => {
    expect(compareVersions('57.0.9', '57.0.15')).toBeLessThan(0);
    expect('57.0.9' > '57.0.15').toBe(true); // the trap, stated

    const late = selectCandidates({
      packument: await packument(),
      pin: '57.0.8',
      nowMs: V15_ADOPTABLE_MS,
    });
    expect(late.patch).toBe('57.0.15');
  });

  it('never selects the canary, however mature and however high it sorts', async () => {
    const doc = await packument();

    // The canary is mature at every instant this suite uses, and it sorts above every 57
    // release — so if the stable filter were dropped it would win the MAJOR outcome.
    const canaryMatureAt = Date.parse(doc.time['58.0.0-canary-20260812-27f94d4']!) + 8 * 86_400_000;
    expect(V15_ADOPTABLE_MS).toBeGreaterThan(canaryMatureAt);

    const result = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V15_ADOPTABLE_MS });
    expect(result.major).toBeNull();
    expect(result.patch).toBe('57.0.15');
  });

  it('ignores a back-published old-line patch for a newer pin', async () => {
    const doc = await packument();

    // `55.0.29` was published 2026-08-17T14:15:57.925Z — AFTER the whole 57 line opened.
    // A "newest published mature stable" selector would pick it; comparing against the
    // PIN is what makes that impossible.
    expect(Date.parse(doc.time['55.0.29']!)).toBeGreaterThan(Date.parse(doc.time['57.0.12']!));
    const result = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V15_ADOPTABLE_MS });
    expect(result.patch).toBe('57.0.15');
    expect(result.major).toBeNull();
  });

  it('reports the NEWEST mature major and counts the ones it passed', async () => {
    const doc = await packument();

    // Pinned to the 54 line: 55, 56 and 57 are all mature. Announcing 55 while 57 exists
    // would be a lie of omission, so the newest wins and the two passed are counted.
    const result = selectCandidates({ packument: doc, pin: '54.0.34', nowMs: V15_ADOPTABLE_MS });
    expect(result.major).toBe('57.0.15');
    expect(result.majorsSkipped).toBe(2);
    expect(result.patch).toBe('54.0.37');
    expect(result.adoptable).toBe(true);
  });

  it('reports majorsSkipped = 0 when exactly one newer major exists', async () => {
    const result = selectCandidates({
      packument: await packument(),
      pin: '56.0.17',
      nowMs: V15_ADOPTABLE_MS,
    });
    expect(result.major).toBe('57.0.15');
    expect(result.majorsSkipped).toBe(0);
  });

  it('flags a MINOR bump, on real data — expo 20.0.x → 20.1.x', async () => {
    const doc = await packument();

    // The 57 line has no minors at all, so this row uses the one real family that does.
    // `20.0.5` was itself back-published AFTER `20.1.0`, which is why the pin comparison
    // and the minor detection are separate questions.
    const bump = selectCandidates({ packument: doc, pin: '20.0.3', nowMs: V15_ADOPTABLE_MS });
    expect(bump.patch).toBe('20.1.4');
    expect(bump.minorBump).toBe(true);

    const noBump = selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V15_ADOPTABLE_MS });
    expect(noBump.patch).toBe('57.0.15');
    expect(noBump.minorBump).toBe(false);
  });

  it('skips a deprecated version even when it would otherwise win', async () => {
    const doc = await packument();

    // `18.0.8` is deprecated and `18.0.9` is not, so the deprecated one is passed over.
    const real = selectCandidates({ packument: doc, pin: '18.0.6', nowMs: V15_ADOPTABLE_MS });
    expect(doc.versions['18.0.8']?.deprecated).toBeDefined();
    expect(real.patch).toBe('18.0.9');

    // INVERTED, so the filter cannot pass by accident: deprecate the winner and the
    // verdict must fall back, not stay.
    const deprecatedWinner = structuredClone(doc);
    deprecatedWinner.versions['18.0.9']!.deprecated = 'use a supported SDK';
    expect(
      selectCandidates({ packument: deprecatedWinner, pin: '18.0.6', nowMs: V15_ADOPTABLE_MS })
        .patch,
    ).toBeNull();
  });

  it('drops a version with a tombstoned time entry rather than crashing on it', async () => {
    const doc = structuredClone(await packument());

    // Real tombstones carry a `time` entry and NO `versions` entry — already covered by
    // iterating `versions`. The inverse (a `versions` entry whose `time` is missing) is
    // what step 1 of the selector guards, and it is asserted here directly.
    delete doc.time['57.0.15'];
    expect(
      selectCandidates({ packument: doc, pin: '57.0.12', nowMs: V15_ADOPTABLE_MS }).patch,
    ).toBe('57.0.14');
  });

  interface SelectArgs {
    packument: unknown;
    pin: string;
    nowMs: number;
  }
  const fatal: [string, () => SelectArgs | Promise<SelectArgs>, RegExp][] = [
    [
      'a pin absent from the registry',
      async () => ({ packument: await packument(), pin: '57.0.99', nowMs: V15_ADOPTABLE_MS }),
      /absent from the registry/,
    ],
    [
      'a range pin',
      async () => ({ packument: await packument(), pin: '~57.0.12', nowMs: V15_ADOPTABLE_MS }),
      /not an exact x\.y\.z version/,
    ],
    [
      'a document with no `time` map — the abbreviated packument',
      () => ({
        packument: { versions: { '57.0.12': {} } },
        pin: '57.0.12',
        nowMs: V15_ADOPTABLE_MS,
      }),
      /no `versions` or no `time`/,
    ],
    [
      'a document with no `versions` map',
      () => ({
        packument: { time: { '57.0.12': '2026-08-10T15:43:36.503Z' } },
        pin: '57.0.12',
        nowMs: V15_ADOPTABLE_MS,
      }),
      /no `versions` or no `time`/,
    ],
  ];

  it.each(fatal)('exits 2 on %s', async (_label, build, message) => {
    const args = await build();
    expect(() => selectCandidates(args)).toThrowError(message);
    try {
      selectCandidates(args);
    } catch (error) {
      expect(exitCodeOf(error)).toBe(EXIT_DID_NOT_RUN);
    }
  });

  it('holds the 8-day threshold as a constant, not an input', async () => {
    // `portfolio/rules/mobile/tech-stack.md` is the rule; this constant is its only
    // other copy. The reusable and the composite action must expose no way to lower it.
    expect(ADOPTION_MIN_AGE_DAYS).toBe(8);
    const [action, reusable] = await Promise.all([
      readFile(path.join(ACTION_DIR, 'action.yml'), 'utf8'),
      readFile(REUSABLE, 'utf8'),
    ]);
    expect(asRecord(asRecord(parseYaml(action))?.['inputs'])).not.toHaveProperty('min-age-days');
    expect(asRecord(asRecord(parseYaml(action))?.['inputs'])).not.toHaveProperty('service-path');
    for (const forbidden of ['min-age-days', 'service-path']) {
      expect(reusable).not.toContain(`${forbidden}:\n`);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// renderIssue + parseMarker
// ═══════════════════════════════════════════════════════════════════════════

describe('renderIssue — machine-rendered, marker-bearing, honest about a major', () => {
  async function rendered(pin: string, nowMs: number, catalogName = 'expo'): Promise<RenderedIssue> {
    const doc = await packument();
    const selection = selectCandidates({ packument: doc, pin, nowMs });
    return renderIssue({
      selection,
      workspaceFile: 'pnpm-workspace.yaml',
      catalogName,
      publishedAt: doc.time,
      provenance: {
        checkedAt: new Date(nowMs).toISOString(),
        runUrl: 'https://github.com/o/r/actions/runs/1',
        registryModified: doc.time['modified'],
      },
    });
  }

  it('carries the marker with BOTH identity fields, parseable back out', async () => {
    const issue = await rendered('57.0.12', V13_ADOPTABLE_MS);
    const marker = parseMarker(issue.body);
    expect(marker).toEqual({
      'workspace-file': 'pnpm-workspace.yaml',
      'catalog-name': 'expo',
      pin: '57.0.12',
      patch: '57.0.13',
      major: null,
    });
    expect(issue.title).toContain('57.0.13');
    expect(issue.title).toContain('57.0.12');
  });

  it('tells the reader how to adopt, how to track and how to snooze', async () => {
    const issue = await rendered('57.0.12', V13_ADOPTABLE_MS);
    expect(issue.body).toContain('sdk-upgrade.md');
    expect(issue.body).toContain('Do not hand-edit the catalog');
    expect(issue.body).toContain('pnpm issues:capture');
    expect(issue.body).toContain('work-tracking.md');
    expect(issue.body).toContain('snooze');
    // The §1 carve-out's load-bearing clause must be stated in the body itself.
    expect(issue.body).toMatch(/recomputed/i);
  });

  it('does NOT call a major a refresh', async () => {
    const issue = await rendered('54.0.34', V15_ADOPTABLE_MS);
    expect(issue.body).toContain('newer major');
    expect(issue.body).toContain('2 intermediate majors');
    // The measured honesty clause. A patch clears zero of the 22 exact blessings; a
    // major clears few. The body must say so rather than imply a dependency refresh.
    expect(issue.body).toContain('not a dependency refresh');
    expect(issue.body).toMatch(/5 of 22/);
  });

  it('warns on a minor bump', async () => {
    const issue = await rendered('20.0.3', V15_ADOPTABLE_MS);
    expect(issue.body).toContain('MINOR bump');
    const quiet = await rendered('57.0.12', V15_ADOPTABLE_MS);
    expect(quiet.body).not.toContain('MINOR bump');
  });

  it('states that its own timestamp is NOT a heartbeat', async () => {
    // Two claims were deleted from the design outright — that the issue's open/closed
    // state is the heartbeat, and that its last-updated time is. The body must not
    // reintroduce either by implication.
    const issue = await rendered('57.0.12', V13_ADOPTABLE_MS);
    expect(issue.body).toContain('not a heartbeat');
  });

  it('is a pure function — the same inputs render the same bytes', async () => {
    const a = await rendered('57.0.12', V13_ADOPTABLE_MS);
    const b = await rendered('57.0.12', V13_ADOPTABLE_MS);
    expect(a.body).toBe(b.body);
    expect(a.title).toBe(b.title);
  });
});

describe('parseMarker — everything that is not this producer is null', () => {
  const notMine: [string, string][] = [
    ['a body with no marker', 'expo-doctor fails on every PR. See the CI logs.'],
    ['a marker that is not JSON', '<!-- gco-expo-adoptable: not json -->'],
    ['a marker missing workspace-file', '<!-- gco-expo-adoptable: {"catalog-name":"expo"} -->'],
    ['a marker missing catalog-name', '<!-- gco-expo-adoptable: {"workspace-file":"a.yaml"} -->'],
    ['an unterminated marker', '<!-- gco-expo-adoptable: {"workspace-file":"a.yaml"'],
    ['an empty body', ''],
  ];

  it.each(notMine)('returns null for %s', (_label, body) => {
    expect(parseMarker(body)).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// reconcile
// ═══════════════════════════════════════════════════════════════════════════

describe('reconcile — identity is the MARKER, never the label', () => {
  const SUBJECT = { workspaceFile: 'pnpm-workspace.yaml', catalogName: 'expo' };

  async function desired(
    pin: string,
    nowMs: number,
    subject = SUBJECT,
  ): Promise<RenderedIssue & { adoptable: boolean }> {
    const doc = await packument();
    const selection = selectCandidates({ packument: doc, pin, nowMs });
    const issue = renderIssue({
      selection,
      workspaceFile: subject.workspaceFile,
      catalogName: subject.catalogName,
      publishedAt: doc.time,
      provenance: {
        checkedAt: new Date(nowMs).toISOString(),
        runUrl: 'https://github.com/o/r/actions/runs/1',
        registryModified: doc.time['modified'],
      },
    });
    return { ...issue, adoptable: selection.adoptable };
  }

  it('IDEMPOTENCY — feeding reconcile exactly what renderIssue just produced is a NOOP', async () => {
    const want = await desired('57.0.12', V13_ADOPTABLE_MS);

    // Deterministic, no network, no clock. This is the whole steady state: a daily job
    // that has nothing new to say must make ZERO GitHub writes.
    const plan = reconcile({
      candidates: [{ number: 7, state: 'open', title: want.title, body: want.body }],
      desired: want,
      subject: SUBJECT,
    });
    expect(plan.action).toBe('NOOP');
    expect(plan.ignored).toEqual([]);
  });

  it('stays a NOOP when only the provenance moved — a new run is not a new verdict', async () => {
    const yesterday = await desired('57.0.12', V13_ADOPTABLE_MS);
    const today = await desired('57.0.12', V13_ADOPTABLE_MS + 86_400_000);

    // The bodies DIFFER byte-for-byte (the timestamp moved) and the verdict did not.
    expect(today.body).not.toBe(yesterday.body);
    expect(
      reconcile({
        candidates: [{ number: 7, state: 'open', title: yesterday.title, body: yesterday.body }],
        desired: today,
        subject: SUBJECT,
      }).action,
    ).toBe('NOOP');
  });

  it('IGNORES a labelled issue with NO marker — not adopted, not fatal', async () => {
    const want = await desired('57.0.12', V13_ADOPTABLE_MS);

    // The exact issue a human would reach for this label on. Under label-only identity
    // the next run would PATCH its title and body out of existence.
    const humans = {
      number: 38,
      state: 'open',
      title: 'expo-doctor fails on every PR',
      body: 'Since 2026-08-18 `ci / Lint` is red at the expo-doctor step.',
    };
    const plan = reconcile({ candidates: [humans], desired: want, subject: SUBJECT });
    expect(plan.action).toBe('CREATE');
    expect(plan.issue).toBeNull();
    expect(plan.ignored).toEqual([38]);
  });

  it('IGNORES a labelled issue carrying a DIFFERENT marker', async () => {
    const mine = await desired('57.0.12', V13_ADOPTABLE_MS);
    const theirs = await desired('57.0.12', V13_ADOPTABLE_MS, {
      workspaceFile: 'apps/other/pnpm-workspace.yaml',
      catalogName: 'expo',
    });
    const alsoTheirs = await desired('57.0.12', V13_ADOPTABLE_MS, {
      workspaceFile: 'pnpm-workspace.yaml',
      catalogName: 'expo-legacy',
    });

    // The design's subject dimension is (workspace-file, catalog-name) and BOTH halves
    // discriminate. A monorepo with two mobile apps is two subjects and two notices.
    const plan = reconcile({
      candidates: [
        { number: 11, state: 'open', title: theirs.title, body: theirs.body },
        { number: 12, state: 'open', title: alsoTheirs.title, body: alsoTheirs.body },
      ],
      desired: mine,
      subject: SUBJECT,
    });
    expect(plan.action).toBe('CREATE');
    expect(plan.ignored).toEqual([11, 12]);
  });

  it('exits 2 ONLY on a duplicate MARKER match, listing both numbers', async () => {
    const want = await desired('57.0.12', V13_ADOPTABLE_MS);
    const twice = [
      { number: 21, state: 'open', title: want.title, body: want.body },
      { number: 22, state: 'closed', title: want.title, body: want.body },
    ];
    expect(() => reconcile({ candidates: twice, desired: want, subject: SUBJECT })).toThrowError(
      /#21, #22/,
    );
    try {
      reconcile({ candidates: twice, desired: want, subject: SUBJECT });
    } catch (error) {
      expect(exitCodeOf(error)).toBe(EXIT_DID_NOT_RUN);
    }
  });

  it('the whole lifecycle table', async () => {
    const quiet = await desired('57.0.12', V13_ADOPTABLE_MS - 1);
    const patch13 = await desired('57.0.12', V13_ADOPTABLE_MS);
    const patch15 = await desired('57.0.12', V15_ADOPTABLE_MS);
    expect(quiet.adoptable).toBe(false);
    expect(patch13.adoptable).toBe(true);

    const open = (issue: { title: string; body: string }) => ({
      number: 5,
      state: 'open',
      ...issue,
    });
    const closed = (issue: { title: string; body: string }) => ({
      number: 5,
      state: 'closed',
      ...issue,
    });

    // none + nothing to do → no write at all. The ONLY quiet path.
    expect(reconcile({ candidates: [], desired: quiet, subject: SUBJECT }).action).toBe('NOOP');
    // none + adoptable → one notification, ever.
    expect(reconcile({ candidates: [], desired: patch13, subject: SUBJECT }).action).toBe('CREATE');
    // open + nothing to do → comment, then close.
    const close = reconcile({ candidates: [open(patch13)], desired: quiet, subject: SUBJECT });
    expect(close.action).toBe('CLOSE');
    expect(close.comment).toContain('current');
    // open + adoptable + body differs → PATCH, and NO comment: GitHub does not notify on
    // a body edit but does on a comment.
    const update = reconcile({ candidates: [open(patch13)], desired: patch15, subject: SUBJECT });
    expect(update.action).toBe('UPDATE');
    expect(update.comment).toBeNull();
    // closed + nothing to do → no write.
    expect(reconcile({ candidates: [closed(patch13)], desired: quiet, subject: SUBJECT }).action).toBe(
      'NOOP',
    );
    // closed + adoptable on the SAME fact → the close was a snooze and it holds.
    expect(
      reconcile({ candidates: [closed(patch13)], desired: patch13, subject: SUBJECT }).action,
    ).toBe('NOOP');
    // closed + a strictly newer patch → reopen, update and comment naming what is new.
    const reopen = reconcile({ candidates: [closed(patch13)], desired: patch15, subject: SUBJECT });
    expect(reopen.action).toBe('REOPEN');
    expect(reopen.comment).toContain('57.0.15');
  });

  it('reopens on a newly-appeared MAJOR even when the patch has not moved', async () => {
    const patchOnly = await desired('56.0.17', V15_ADOPTABLE_MS);
    // Same subject, same patch verdict, but the marker records no major yet.
    const snoozed = structuredClone(patchOnly);
    snoozed.body = snoozed.body.replace('"major":"57.0.15"', '"major":null');

    const plan = reconcile({
      candidates: [{ number: 9, state: 'closed', title: snoozed.title, body: snoozed.body }],
      desired: patchOnly,
      subject: SUBJECT,
    });
    expect(plan.action).toBe('REOPEN');
    expect(plan.reason).toContain('major');
  });

  it('accepts the single-issue `existing` shape as well as a candidate list', async () => {
    const want = await desired('57.0.12', V13_ADOPTABLE_MS);
    expect(
      reconcile({
        existing: { number: 7, state: 'open', title: want.title, body: want.body },
        desired: want,
        subject: SUBJECT,
      }).action,
    ).toBe('NOOP');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// H2
// ═══════════════════════════════════════════════════════════════════════════

describe('checkScheduleLiveness — H2, and it must not latch', () => {
  const NOW = Date.parse('2026-08-22T04:17:00.000Z');
  const HOUR = 3_600_000;

  it('PASSES when there is no prior scheduled run at all — installation day', () => {
    // "Infinitely old" is the natural reading and it would fail the notifier on the day
    // it ships. There is no comparand, so there is no finding.
    const result = checkScheduleLiveness({ runs: [], nowMs: NOW });
    expect(result.ok).toBe(true);
    expect(result.newestAt).toBeNull();
    expect(result.reason).toContain('installation day');
  });

  it('DOES NOT LATCH — a FAILED scheduled run inside the window still counts as alive', () => {

    // THE DEFECT THIS ROW EXISTS TO PREVENT. The naive form asks for the newest run with
    // `status=success` and exits 1 when none is inside 72 h. But a run that exits 1 is
    // not a success — so every later run also finds no success, and the job fails
    // forever until someone mutes it. Liveness is *did the scheduler fire*, not *did the
    // job pass*.
    const failedYesterday = [
      { run_started_at: new Date(NOW - 24 * HOUR).toISOString(), conclusion: 'failure' },
    ];
    const failed = checkScheduleLiveness({ runs: failedYesterday, nowMs: NOW });
    expect(failed.ok).toBe(true);
    // `ok: true` ALONE cannot prove this: a success-only filter would drop the failed
    // run, leave the list empty, and pass through the installation-day branch — the same
    // verdict for the opposite reason, and a test asserting only `ok` would stay green
    // against the very defect it exists to catch. So assert the run was COUNTED.
    expect(failed.newestAt).toBe(new Date(NOW - 24 * HOUR).toISOString());
    expect(failed.reason).toContain('newest completed scheduled run');
    expect(failed.reason).not.toContain('installation day');

    // Same for a CANCELLED run — which is exactly what `cancel-in-progress: true`
    // produces when a `workflow_dispatch` dry run pre-empts an in-flight scheduled run.
    // A cancelled run records no success, but it does record a completion.
    const cancelled = [
      { run_started_at: new Date(NOW - 12 * HOUR).toISOString(), conclusion: 'cancelled' },
    ];
    const stopped = checkScheduleLiveness({ runs: cancelled, nowMs: NOW });
    expect(stopped.ok).toBe(true);
    expect(stopped.newestAt).toBe(new Date(NOW - 12 * HOUR).toISOString());
    expect(stopped.reason).not.toContain('installation day');
  });

  it('FAILS past 72 h — three cron periods, absorbing the measured 39–162 min drift', () => {
    expect(LIVENESS_MAX_AGE_MS).toBe(72 * HOUR);

    const justInside = [{ run_started_at: new Date(NOW - 72 * HOUR).toISOString() }];
    expect(checkScheduleLiveness({ runs: justInside, nowMs: NOW }).ok).toBe(true);

    const justOutside = [{ run_started_at: new Date(NOW - 72 * HOUR - 1).toISOString() }];
    const stale = checkScheduleLiveness({ runs: justOutside, nowMs: NOW });
    expect(stale.ok).toBe(false);
    expect(stale.reason).toContain('stopped firing');
  });

  it('takes the NEWEST run, whatever order the API returned them in', () => {
    const result = checkScheduleLiveness({
      runs: [
        { run_started_at: new Date(NOW - 200 * HOUR).toISOString() },
        { run_started_at: new Date(NOW - 6 * HOUR).toISOString() },
        { run_started_at: new Date(NOW - 100 * HOUR).toISOString() },
      ],
      nowMs: NOW,
    });
    expect(result.ok).toBe(true);
    expect(result.newestAt).toBe(new Date(NOW - 6 * HOUR).toISOString());
  });

  it('falls back to created_at and ignores an unparseable stamp', () => {
    expect(
      checkScheduleLiveness({
        runs: [{ created_at: new Date(NOW - HOUR).toISOString() }, { run_started_at: 'nonsense' }],
        nowMs: NOW,
      }).ok,
    ).toBe(true);
    // Every stamp unparseable is indistinguishable from no runs, and PASSES — the same
    // reason installation day does.
    expect(checkScheduleLiveness({ runs: [{ run_started_at: 'nonsense' }], nowMs: NOW }).ok).toBe(
      true,
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// The delivery shape
// ═══════════════════════════════════════════════════════════════════════════

describe('the reusable and the composite action', () => {
  it('is named for a scope the closed set actually contains', () => {
    // `devkit/rules/reusable-workflows.md` §2 defines a CLOSED scope set. `expo` is not
    // in it; `mobile` is. §1 additionally forbids a subdirectory — GitHub rejects a
    // reusable reference into one at compile time.
    expect(path.basename(REUSABLE)).toBe(REUSABLE_FILE);
    expect(REUSABLE_FILE.startsWith('gco-mobile-')).toBe(true);
    expect(path.dirname(REUSABLE)).toBe(path.join(DEVKIT_ROOT, '.github/workflows'));
  });

  it('declares workflow_call, the three inputs, and NO secrets block', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')));
    const call = asRecord(asRecord(doc?.['on'])?.['workflow_call']);
    expect(call).toBeDefined();
    expect(Object.keys(asRecord(call?.['inputs']) ?? {}).sort()).toEqual([
      'catalog-name',
      'dry-run',
      'workspace-file',
    ]);
    // No `secrets:` anywhere: the job runs no `pnpm install`, so it needs no registry
    // credential, and adding one would drag the notifier into secret-bearing territory.
    expect(call).not.toHaveProperty('secrets');
    expect(asRecord(asRecord(doc?.['jobs'])?.[REUSABLE_JOB_KEY])).not.toHaveProperty('secrets');
    expect(asRecord(asRecord(call?.['inputs'])?.['catalog-name'])?.['default']).toBe('expo');
    expect(asRecord(asRecord(call?.['inputs'])?.['workspace-file'])?.['default']).toBe(
      'pnpm-workspace.yaml',
    );
  });

  it('declares explicit least-privilege permissions including actions: read for H2', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')));
    // `cicd.md` §7 — explicit, never the repository or organization default. `issues:
    // write` is the hosted-only write scope that pins the job to a hosted runner; `actions: read` is
    // what makes H2 reachable at all, and is deliberately NOT `actions: write`.
    expect(asRecord(doc?.['permissions'])).toEqual({
      contents: 'read',
      issues: 'write',
      actions: 'read',
    });
    // §10: a reusable job never overrides the workflow-level block.
    expect(asRecord(asRecord(doc?.['jobs'])?.[REUSABLE_JOB_KEY])).not.toHaveProperty('permissions');
  });

  it('stays on a literal hosted runner with a runner-class comment naming issues: write', async () => {
    const raw = await readFile(REUSABLE, 'utf8');
    const doc = asRecord(parseYaml(raw));
    const job = asRecord(asRecord(doc?.['jobs'])?.[REUSABLE_JOB_KEY]);
    expect(job?.['runs-on']).toBe('ubuntu-latest');
    expect(raw).toMatch(/runner-class:/);
    // §10 requires a credential-bearing exclusion to name WHICH credential pins it.
    expect(raw).toMatch(/runner-class:[\s\S]{0,400}issues: write/);
  });

  it('keys concurrency on BOTH inputs plus the ref, so two subjects cannot cancel each other', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')));
    const concurrency = asRecord(doc?.['concurrency']);
    const group = String(concurrency?.['group']);
    // §8: `github.ref` inside a called workflow is the CALLER's ref, identical across
    // every invocation in one run. A monorepo with two mobile apps calls this twice, so
    // a ref-only group would silently drop one of the two subjects.
    expect(group).toContain('inputs.workspace-file');
    expect(group).toContain('inputs.catalog-name');
    expect(group).toContain('github.ref');
    expect(concurrency?.['cancel-in-progress']).toBe(true);
  });

  it('delegates to the composite action at @v1 and inlines no logic', async () => {
    const doc = asRecord(parseYaml(await readFile(REUSABLE, 'utf8')));
    const job = asRecord(asRecord(doc?.['jobs'])?.[REUSABLE_JOB_KEY]);
    const steps = (job?.['steps'] ?? []) as Record<string, unknown>[];
    const usesOf = (step: Record<string, unknown>): string =>
      typeof step['uses'] === 'string' ? step['uses'] : '';
    const delegate = steps.find((step) => usesOf(step).includes('expo-adoptable'));
    // Pinned to `@v1`, exactly as a foreign caller would reference it — resolved by
    // GitHub out of gco-devkit at that tag, never out of the calling repository.
    expect(delegate?.['uses']).toBe(
      'galanov-and-co/gco-devkit/.github/actions/expo-adoptable@v1',
    );
    expect(asRecord(delegate?.['with'])).toEqual({
      'workspace-file': '${{ inputs.workspace-file }}',
      'catalog-name': '${{ inputs.catalog-name }}',
      'dry-run': '${{ inputs.dry-run }}',
    });
  });

  it('the composite action pins Node and passes every value through env, never ${{ }} in run', async () => {
    const raw = await readFile(path.join(ACTION_DIR, 'action.yml'), 'utf8');
    const doc = asRecord(parseYaml(raw));
    const steps = (asRecord(doc?.['runs'])?.['steps'] ?? []) as Record<string, unknown>[];

    const usesOf = (step: Record<string, unknown>): string =>
      typeof step['uses'] === 'string' ? step['uses'] : '';
    const setup = steps.find((step) => usesOf(step).startsWith('actions/setup-node'));
    expect(setup?.['uses']).toBe('actions/setup-node@v7');
    // `cicd.md` §5: pinned, and matched to the `engines.node` floor gco-devkit declares.
    expect(asRecord(setup?.['with'])?.['node-version']).toBe('26.14.0');

    const run = steps.find((step) => typeof step['run'] === 'string');
    expect(String(run?.['run'])).toBe('node "${GITHUB_ACTION_PATH}/expo-adoptable.mjs"');
    // `$GITHUB_ACTION_PATH` is expanded by the SHELL, not by the templating engine, so
    // no `${{ }}` reaches the run body at all.
    expect(String(run?.['run'])).not.toContain('${{');
    expect(asRecord(run?.['env'])?.['GITHUB_TOKEN']).toBe('${{ github.token }}');
  });

  it('the script is dependency-free — `node:` builtins only', async () => {
    const source = await readFile(SCRIPT, 'utf8');
    const specifiers = [...source.matchAll(/^import\s[\s\S]*?from '([^']+)'/gm)].map((m) => m[1]);
    const dynamic = [...source.matchAll(/await import\('([^']+)'\)/g)].map((m) => m[1]);
    for (const specifier of [...specifiers, ...dynamic]) {
      expect(specifier, `${specifier} is not a node: builtin`).toMatch(/^node:/);
    }
    // Nothing to install means no lockfile to resolve and no registry token to grant —
    // which is what keeps the whole notifier out of secret-bearing territory.
    expect(source).not.toContain('require(');
  });

  it('the registry base is a constant with no production injection point', async () => {
    const source = await readFile(SCRIPT, 'utf8');
    // The FULL packument: the abbreviated one carries no `time` map and cannot answer an
    // age question. `dry-run` is the only production instrument and it can only make the
    // job do LESS — there is no env var that redirects the registry or injects a clock.
    expect(REGISTRY_URL).toBe('https://registry.npmjs.org/expo');
    expect(source).not.toMatch(/env\.[A-Z_]*REGISTRY/);
    expect(source).not.toMatch(/env\.[A-Z_]*NOW/);
    expect(source).not.toMatch(/env\.[A-Z_]*MIN_AGE/);
  });
});
