/**
 * run — mobile (Expo/React Native) checks (execution plan §6.2, §6.3, §6.4;
 * design §9 mobile row).
 *
 * Covers every mobile run check three-phase against the installed shared
 * `full-multi-stack` scaffold (2 mobile instances: `rider`, `driver` — §6.7):
 *
 *  | check        | positive + no-op proof                 | negative              |
 *  |--------------|----------------------------------------|-----------------------|
 *  | deps:expo-   | the four derived sizes it prints are   | an Expo-owned package |
 *  | catalog:check| all above their floors (fixpoint,      | moved out of          |
 *  |              | declared ∩ derived, subtree, singleton | catalog:expo;         |
 *  |              | set) — every assertion in this gate    | + a singleton         |
 *  |              | ranges over a set it DERIVES           | exclusion stripped of |
 *  |              |                                        | its workspace shape   |
 *  | format:check | runs; matched >0 files (not "No files")| mis-indented file     |
 *  | lint:code    | files-linted > 0 (ESLint composition   | no-unused-vars;       |
 *  |              | loads — §5.2 plugin-collision guard)   | + test-filename rule; |
 *  |              |                                        | + no-restricted-      |
 *  |              |                                        | imports (thin routes);|
 *  |              |                                        | + no-restricted-syntax|
 *  |              |                                        | (color literals)      |
 *  | test:unit    | Jest numTotalTests > 0 (+ architecture | failing unit test;    |
 *  |              | fitness test rides along)              | + a leading token     |
 *  |              |                                        | below 1.5;            |
 *  |              |                                        | + a bundled Latin     |
 *  |              |                                        | face without U+202F,  |
 *  |              |                                        | beside one allowed    |
 *  |              |                                        | to lack it (per-face  |
 *  |              |                                        | allowance)            |
 *  | build        | expo export emits a Hermes bundle      | unresolvable import   |
 *  | (expo export)| (>0 .hbc; Metro/babel/Uniwind assemble)| (Metro resolve error) |
 *  |              | AND the bundle carries tokens that     | root layout's         |
 *  |              | exist only in src/global.css           | `import '../global    |
 *  |              |                                        | .css'` deleted —      |
 *  |              |                                        | asserts EXIT 0 with   |
 *  |              |                                        | the tokens GONE       |
 *  | eas-build-   | EAS's order on an app with native keys:| the sync back in      |
 *  | pre-install  | the hook, then `expo prebuild` per     | `eas-build-post-      |
 *  |              | platform; every language's             | install`, run AFTER   |
 *  |              | `InfoPlist.strings` and `strings.xml`  | prebuild — asserts    |
 *  |              | holds its exact string and prebuild    | EXIT 0 with the files |
 *  |              | prints no locale-file warning          | ABSENT                |
 *
 * §6.4 NO-OP RULES applied here:
 *  - lint:code is check-only (`eslint . --max-warnings 0`); the positive proof runs
 *    `eslint . --max-warnings 0 --format json` (non-mutating) — mirroring the
 *    gate exactly, so exit 0 == lint:code passes — and the linted-file count is
 *    available. A >0 file count ALSO proves the mobile ESLint flat-config
 *    composition
 *    actually LOADS (expo + shared-strict dedup, design §5.2 — the "Cannot
 *    redefine plugin" class): a broken composition throws at load, linting 0
 *    files.
 *  - test:unit parses the Jest `--json` reporter for numTotalTests > 0 (Jest and
 *    Vitest both expose a top-level `numTotalTests`; the shared `countTotalTests`
 *    reads it — see the note in `harness/run.ts`). The Jest run also executes the
 *    ported architecture-fitness test (`tests/architecture.unit.test.ts`), which
 *    "rides along" (design §9) — no separate check needed.
 *  - format:check asserts prettier matched >0 files (output lacks "No files
 *    matching the pattern were found"), so a prettier-ignore that swallowed the
 *    whole tree would fail rather than vacuously pass.
 *
 * NEGATIVE MUTATIONS (`harness/run-mutations.ts`):
 *  - deps:expo-catalog:check → `mutateExpoCatalogBoundary` (`expo-router` moved
 *    from `catalog:expo` to `catalog:mobile`, in the manifest AND the workspace
 *    catalog together). The assertion pins EXIT 1 rather than a bare non-zero:
 *    this gate reserves 2 for "could not run", and a copy whose `node_modules`
 *    did not come across exits 2 on every mutation — which would satisfy a
 *    non-zero check while proving nothing. It also pins the `[1]` finding text,
 *    so an unrelated failure cannot stand in for the one being provoked.
 *  - deps:expo-catalog:check → `mutateSingletonExclusionShape` (the `frontend/*`
 *    importers deleted from the copy's `pnpm-workspace.yaml`, WITHOUT
 *    reinstalling). One of the four singleton exclusions records a workspace
 *    precondition — the second `react-refresh` copy exists only because a
 *    frontend importer put a newer one in the workspace — and the staleness
 *    check does not judge an entry whose precondition is absent, because
 *    otherwise the emitted gate is red on arrival in every mobile-only scaffold.
 *    Narrowing a §6 retirement mechanism is only safe if the suppression narrows
 *    with it, and this row is what proves it does: the duplicate is still in
 *    `node_modules`, the entry is inert, and the gate reports the finding.
 *  - format → `mutateMobileFormat` (mis-indentation).
 *  - lint:code → `mutateMobileLintCode` (non-fixable no-unused-vars) AND
 *    `mutateMobileTestFilename` (a misnamed `*.test.ts` that fires the
 *    `local/test-filename-pattern` rule — the backstop against Jest silently
 *    skipping a test whose filename lacks the `.unit`/`.integration` infix) AND
 *    `mutateMobileRestrictedImport` (a route importing a forbidden deep module
 *    path — fires `no-restricted-imports`, the thin-route guard, audit §2.3 rec
 *    2a) AND `mutateMobileColorLiteral` (a `text-[#…]` arbitrary color class —
 *    fires `no-restricted-syntax`, the token-discipline guard, audit §2.3 rec
 *    2b). Each new mutation's assertion pins the specific rule name in the
 *    ESLint output so it cannot vacuously pass on an unrelated error.
 *  - test:unit → `mutateMobileTestUnit` (a deliberately-failing Jest test). The
 *    assertion pins the injected test's NAME as Jest's default reporter prints
 *    it (`<suite> › <test>`, shared via `MOBILE_TEST_UNIT_PROBE`) plus a
 *    `Tests: … N failed` tally. A bare non-zero exit is NOT enough here and the
 *    history proves it: while the mobile template was missing jest-expo's
 *    required `@react-native/jest-preset` peer, Jest died at preset load before
 *    any test file and this row passed on that exit code — unable to tell "the
 *    gate fired" from "Jest never started". A run that fails to reach the test
 *    names now reddens the row instead of satisfying it.
 *  - test:unit → `mutateMobileLeadingBelowFloor` (`--leading-display: 1.02` in
 *    the app's `@theme`, PD-253's 1.5 floor) AND `mutateMobileFaceWithoutNnbsp`
 *    (two cmap-only Latin faces without U+202F listed in `BUNDLED_FACES`,
 *    U+202F allowed to fall back for the second only: the first must be named
 *    and the second must not, so an allowance that reaches past its face, or
 *    one the test ignores, is red). Each row runs only the scaffolded test
 *    file it targets and reads Jest's JSON report: that file ran, the named
 *    test failed, and its failure names the defect (`leading-display: 1.02`;
 *    French's `U+202F` against the first planted face).
 *  - build → `mutateMobileBuild` (an unresolvable import in the home route
 *    `src/app/index.tsx` — Metro fails to bundle; the assertion pins Metro's
 *    "Unable to resolve module" error so a bare non-zero can't vacuously pass).
 *  - build → `build:sentry-cli:positive` (the release build's Sentry upload steps
 *    find and run `sentry-cli` from the app, gco-devkit#982) has no negative
 *    row: its negative is the app without its `@sentry/cli` declaration, the
 *    template before that fix, on which the row fails at the resolve.
 *  - eas-build-pre-install → `mutateMobileNativeKeys` on BOTH rows (a fresh
 *    scaffold has no `native.*` key, so prebuild reads no file and the order is
 *    unobservable) and, on the negative, `mutateMobileEasSyncAfterPrebuild`
 *    (the gco-devkit#933 defect: the sync in `eas-build-post-install`, which
 *    EAS runs after prebuild). Prebuild warns about each missing file and exits
 *    0, so the negative asserts exit 0, the warning, and that no strings file
 *    was written — after first proving both native projects were generated.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * PER-INSTANCE BATTERY (§6.7). The FIRST app (`rider`) runs every row above.
 * The SECOND (`driver`) runs three:
 *
 *  | kept on a later app     | why it is per-instance                          |
 *  |-------------------------|-------------------------------------------------|
 *  | `format:check` [positive]     | cheapest proof that prettier resolves THIS app's |
 *  |                         | config and matches >0 of its files               |
 *  | `lint:code` —           | the rule is anchored at `src/app/**`, which      |
 *  | `no-restricted-imports` | strictly subsumes the colour-literal rule's      |
 *  | [negative]                    | `src/**` as a directory-resolution probe and     |
 *  |                         | additionally exercises the expo-router route     |
 *  |                         | layer. After the halving it is also the SOLE     |
 *  |                         | cover for "this app's ESLint composition loads   |
 *  |                         | at all" — re-scope or delete it and that         |
 *  |                         | property is lost silently, every row still green |
 *  | `build` — `expo export` | the only end-to-end exercise of this app's Metro |
 *  | [positive]                    | / `app.config` / bundle identity                 |
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * §6.7 DOCUMENTED EXEMPTIONS — mobile checks NOT covered here, each with its
 * rationale (no silent skips; mirrors the three §6.4 exemptions
 * `performance:lighthouse` / `osv-scan` / `gco-doctor`):
 *
 *  - `lint:tsc` (`tsc --noEmit`) — NOT duplicated here. It is the build
 *    (install + typecheck) tier's mobile work item (`build-install-and-typecheck`),
 *    the empirical backstop for the §5.1 tsconfig composition. Running it again
 *    at the run tier would be redundant cost with no new coverage.
 *
 *  - `expo-doctor` (CI `lint` job runs `pnpm dlx expo-doctor`) — EXEMPT, no
 *    triad. Like `osv-scan`, it is a network-bound check with no clean
 *    deterministic negative: it downloads the doctor package on demand and
 *    validates the installed Expo dependency set against the LIVE Expo registry
 *    (SDK compatibility, duplicate/native-module advisories). Its findings drift
 *    with the registry, so a pinned negative fixture decays exactly like a
 *    CVE-pinned `osv-scan` fixture. It is also `pnpm dlx` (not a scaffolded
 *    `package.json` script), so §6.6's mapping/execution tiers correctly treat
 *    it as infra, not a project check. Verified live in a real scaffold in
 *    Phase 9 (post-plan, account/network-gated).
 *
 *  - `test:integration` (`jest --passWithNoTests`) — EXEMPT here by scope. Its
 *    §6.4 shape (assert ≥1 integration test FILE exists, else the pass is
 *    vacuous) is the same as the worker's; the mobile template ships
 *    `tests/msw-setup.integration.test.ts`, and the CI step is covered by the
 *    §6.6 mapping tier. The design (§9 mobile row) deliberately scopes the
 *    mobile run execution triad to format/lint/test:unit + the architecture
 *    fitness test; integration wiring is proven by the lefthook `-test-unit`
 *    hook + the frontend/worker integration precedent rather than re-paid here.
 *
 *  - NATIVE builds (`eas build`), Maestro E2E
 *    (`maestro test .maestro`), and store submission / OTA publish
 *    (`mobile-deploy.yml`) — EXEMPT: external services (EAS/App Store/Play) +
 *    (the JS-level `expo export` build IS covered in the triad above, and
 *    `expo prebuild --no-install` — which only writes the native projects —
 *    runs in the `eas-build-pre-install` rows; only the NATIVE compile/submit
 *    steps are exempt)
 *    a macOS host + a device emulator, with no pinned-container path (unlike
 *    the frontend VRT Playwright image). Proven in the generated project's own
 *    nightly E2E job + deploy workflow, and exercised in Phase 9 (account-gated,
 *    user-run). Design §9 lists these as deliberately out of scope.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import path from 'node:path';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  countEslintFiles,
  countEslintRule,
  countTotalTests,
  extractJson,
  isFile,
  loadSharedScaffolds,
  mobileDir,
  mutations,
  primeGeneratedClients,
  requireCapabilities,
  rowGate,
  runCommand,
  withMutatedCopy,
  withoutCommandEcho,
  type CommandResult,
  type GeneratedScaffold,
  type InstanceBattery,
} from '../harness/index.js';

// §6.8 — gate on the ACTUAL prerequisites, not the full run capability set. The
// mobile execution checks (`format:check`/`lint:code`/`test:unit`) are
// pure-Node: prettier, eslint, and jest-expo. They need NO Docker / DinD /
// browsers (unlike the frontend a11y/vrt tier, which runs in the pinned
// Playwright image). Gating on `node`+`pnpm` — the real prerequisites plus the
// globalSetup-built shared scaffold — lets them run (non-vacuously) on any host
// with the toolchain, instead of silently skipping wherever Docker is absent.
const gate = requireCapabilities('node', 'pnpm');

/**
 * One test's verdict from Jest's `--json` report: the test titled `title` in the
 * file ending `fileSuffix`, or `undefined` when the file did not run or holds no
 * such test.
 */
function assertionVerdict(
  result: CommandResult,
  fileSuffix: string,
  title: string,
): { status: string; failureMessages: string[] } | undefined {
  const report = extractJson(result.stdout) as {
    testResults?: {
      name?: string;
      assertionResults?: {
        title?: string;
        status?: string;
        failureMessages?: string[];
      }[];
    }[];
  } | null;
  const file = report?.testResults?.find((entry) =>
    (entry.name ?? '').replace(/\\/g, '/').endsWith(fileSuffix),
  );
  const test = file?.assertionResults?.find((entry) => entry.title === title);
  return test?.status === undefined
    ? undefined
    : { status: test.status, failureMessages: test.failureMessages ?? [] };
}

/**
 * Strings that reach a Hermes bundle ONLY through `src/global.css` — the proof
 * that the Tailwind token entry is in the bundler's module graph
 * (mobile/styling.md §1, gco-devkit#215).
 *
 * Both are pinned deliberately, and neither alone is enough:
 *
 *  - `--muted-foreground` is a token NAME, and `global.css` is the ONLY file in
 *    the mobile template that contains that exact string (measured:
 *    `grep -rn -e '--muted-foreground' templates/components/mobile` hits
 *    `src/global.css` three times and nothing else). `src/app/index.tsx` does
 *    carry `text-muted-foreground` — in a comment AND in two live `className`
 *    strings, which DO reach the bundle — but the leading `--` means the token
 *    name is not a substring of the utility class, so a hit on it attributes to
 *    the stylesheet and to nothing else.
 *  - `231 0 11` is the `destructive` light-scheme channel triplet, a token
 *    VALUE that exists in no source file but `global.css`. A pipeline that
 *    carried the names while dropping the values would pass on the name alone.
 *
 * Measured on a real scaffold before this assertion was written: absent from
 * both bundles without the root layout's import, present in both with it.
 */
const GLOBAL_CSS_ONLY_TOKENS = ['--muted-foreground', '231 0 11'] as const;

/**
 * Which of `GLOBAL_CSS_ONLY_TOKENS` appear in an export's Hermes bundles.
 *
 * Hermes bytecode is not text, but its string table is stored verbatim, so a
 * `latin1` read finds a literal byte sequence without the false negatives a
 * `utf-8` decode of arbitrary bytes would introduce.
 */
async function readBundleTokens(
  outDir: string,
  bundles: string[],
): Promise<string[]> {
  const found = new Set<string>();
  for (const file of bundles.filter((f) => f.endsWith('.hbc'))) {
    const bytes = await readFile(
      path.join(outDir, '_expo', 'static', 'js', 'ios', file),
      'latin1',
    );
    for (const token of GLOBAL_CSS_ONLY_TOKENS) {
      if (bytes.includes(token)) found.add(token);
    }
  }
  return [...found];
}

/** What `expo prebuild` prints for a language whose `locales` file it cannot read; it then skips the language and exits 0. */
const LOCALE_FILE_WARNING = 'Failed to parse JSON of locale file for language:';

/**
 * What git ignores in a mobile app and EAS's upload therefore never carries:
 * the two directories `gco-i18n sync` builds, and the native projects.
 */
const NOT_IN_THE_UPLOAD = [
  'native-strings',
  'src/utils/i18n/catalogs',
  'ios',
  'android',
] as const;

/** A copy of the scaffold as {@link withNativeKeysCommitted} leaves it. */
interface NativeKeysCopy {
  readonly copy: string;
  readonly appDir: string;
  /** Every user-facing language, each holding both native keys. */
  readonly tags: string[];
}

/**
 * Run `body` on a copy of the scaffold as a product with native keys commits
 * it: the keys in every language, the COMMITTED surfaces synced — so
 * `expo-locales.json` names one `native-strings/<tag>.json` per language — and
 * nothing built on disk. With `installed: false` the copy also has no
 * `node_modules` anywhere, as in the upload EAS builds from; with `true` it
 * keeps the shared scaffold's install.
 *
 * The commit-time sync runs the SHARED scaffold's own `gco-i18n` against the
 * copy, so an uninstalled copy stays uninstalled until the code under test
 * installs it.
 */
function withNativeKeysCommitted<T>(
  target: {
    scaffold: GeneratedScaffold;
    name: string;
    label: string;
    installed: boolean;
  },
  body: (at: NativeKeysCopy) => Promise<T>,
): Promise<T> {
  return withMutatedCopy(
    target.scaffold.projectDir,
    async (copy) => {
      const appDir = path.join(copy, mobileDir(target.name));
      const tags = await mutations.mutateMobileNativeKeys(copy, target.name);
      const gcoI18n = path.join(
        target.scaffold.projectDir,
        mobileDir(target.name),
        'node_modules',
        '.bin',
        'gco-i18n',
      );
      const sync = await runCommand(
        gcoI18n,
        ['sync', '--root', '../..', '--component', target.name],
        { cwd: appDir, timeout: 6 * 60_000 },
      );
      expect(
        sync.exitCode,
        `i18n:sync refused the native keys:\n${sync.output.slice(-3000)}`,
      ).toBe(0);
      for (const dir of NOT_IN_THE_UPLOAD) {
        await rm(path.join(appDir, dir), { recursive: true, force: true });
      }
      // The config names a file per language, and none of them exists: the
      // state in which the order of sync and prebuild decides the outcome.
      const expoLocales = JSON.parse(
        await readFile(path.join(appDir, 'expo-locales.json'), 'utf-8'),
      ) as { locales: Record<string, string> };
      expect(expoLocales.locales).toEqual(
        Object.fromEntries(tags.map((tag) => [tag, `./native-strings/${tag}.json`])),
      );
      expect(await isFile(path.join(appDir, 'native-strings', 'en.json'))).toBe(false);
      expect(
        await isFile(path.join(copy, 'node_modules', '.modules.yaml')),
        'the copy\'s install state',
      ).toBe(target.installed);
      return body({ copy, appDir, tags });
    },
    { label: target.label, excludeNodeModules: !target.installed },
  );
}

/**
 * `expo prebuild` as EAS runs it (`@expo/build-tools` `common/prebuild.ts`):
 * `prebuild --no-install --platform <p>`, no `--clean`, with
 * `EXPO_IMAGE_UTILS_NO_SHARP=1`.
 */
function easPrebuild(
  appDir: string,
  platform: 'ios' | 'android',
): Promise<CommandResult> {
  return runCommand(
    'pnpm',
    ['exec', 'expo', 'prebuild', '--no-install', '--platform', platform],
    { cwd: appDir, timeout: 6 * 60_000, env: { EXPO_IMAGE_UTILS_NO_SHARP: '1' } },
  );
}

/** The directory prebuild writes `<tag>.lproj/InfoPlist.strings` under: `ios/<project>/Supporting`. */
async function iosSupportingDir(appDir: string): Promise<string> {
  const ios = path.join(appDir, 'ios');
  for (const entry of await readdir(ios)) {
    const supporting = path.join(ios, entry, 'Supporting');
    if (await isFile(path.join(supporting, 'Expo.plist'))) return supporting;
  }
  throw new Error(`no ios/<project>/Supporting/Expo.plist under ${ios}: prebuild generated no iOS project`);
}

/** The directory prebuild writes `values-b+<tag>/strings.xml` under, proven generated by its base `values/strings.xml`. */
async function androidResDir(appDir: string): Promise<string> {
  const res = path.join(appDir, 'android', 'app', 'src', 'main', 'res');
  if (!(await isFile(path.join(res, 'values', 'strings.xml')))) {
    throw new Error(`no values/strings.xml under ${res}: prebuild generated no Android project`);
  }
  return res;
}

/** The languages prebuild wrote a strings file for, per platform, by directory name. */
async function nativeStringDirs(appDir: string): Promise<{ ios: string[]; android: string[] }> {
  const ios = (await readdir(await iosSupportingDir(appDir))).filter((entry) => entry.endsWith('.lproj'));
  const android = (await readdir(await androidResDir(appDir))).filter((entry) => entry.startsWith('values-b+'));
  return { ios: ios.sort(), android: android.sort() };
}

/** Run a mobile `package.json` script; never throws. */
function mobileScript(
  scaffold: GeneratedScaffold,
  name: string,
  script: string,
  timeout = 8 * 60_000,
) {
  return runCommand('pnpm', ['run', script], {
    cwd: path.join(scaffold.projectDir, mobileDir(name)),
    timeout,
  });
}

/**
 * Run the mobile check matrix against ONE mobile instance. `full-multi-stack`
 * registers this twice — once per §6.7 per-instance mobile app.
 *
 * The FIRST app runs every row; every LATER one runs only the rows NOT
 * registered through `firstInstanceOnly` — see the header's per-instance table.
 */
function mobileChecks(
  getScaffold: () => GeneratedScaffold,
  name: string,
  battery: InstanceBattery,
): void {
  describe(`mobile "${name}"`, () => {
    /**
     * Registration gate for this instance's battery — `rows(key)` yields `it`
     * when this battery runs the row, and a registrar that registers NOTHING
     * otherwise (never `it.skip`).
     *
     * `local/test-filename-pattern` and `no-unused-vars` drop off the later
     * instance on evidence, not shape: the filename rule takes `basename()` and
     * discards the directory before matching, its `files:` glob is unanchored
     * (`**​/*.test.{ts,tsx}`), and the mutation's path matches identically in
     * either app; the `no-unused-vars` block is unanchored too and its
     * assertion is a bare non-zero exit with no pinned rule name. Neither can
     * observe which app it ran in, so a second run of them is not per-instance
     * coverage.
     */
    const rows = rowGate('mobile', it, { battery });

    // ── deps:expo-catalog:check ──────────────────────────────────────────
    rows('deps:expo-catalog:check:positive').skipIf(gate.skip)(
      'deps:expo-catalog:check — passes; derivation and subtree walk both reached the tree [positive]',
      async () => {
        const result = await mobileScript(
          getScaffold(),
          name,
          'deps:expo-catalog:check',
        );
        expect(
          result.exitCode,
          `mobile ${name} deps:expo-catalog:check failed:\n${result.output.slice(-3000)}`,
        ).toBe(0);

        // §6.4 — exit 0 here is worth nothing on its own. Both halves of this
        // gate range over sets they DERIVE, so a derivation that reached
        // nothing and a subtree walk that saw only the direct dependencies both
        // satisfy every assertion silently. The check prints the four sizes for
        // exactly this reason, and the floors below are what turn them into
        // evidence.
        //
        // The subtree floor is the one that has actually been wrong: under
        // pnpm's isolated layout a package's dependencies are its SIBLINGS in
        // `.pnpm`, not its children, so a walk written for the flat layout
        // reaches ~70 packages, finds zero duplicates, and reads exactly like a
        // clean tree. The floor separates those two regimes; it is deliberately
        // not a pin on a graph size. Measured 2026-08-22T07:49Z on published
        // dependencies: 1123 distinct names in a mobile-only scaffold, 1124 in
        // frontend+mobile. THIS scaffold is `full-multi-stack` with the local
        // devkit checkout linked in, which drags devkit's own graph into the
        // fixture and runs higher than either.
        const summary = withoutCommandEcho(result.output);
        const fixpoint = /fixpoint (\d+)/.exec(summary);
        const declared = /declared ∩ derived (\d+)/.exec(summary);
        const subtree = /subtree (\d+) packages/.exec(summary);
        const singletons = /singleton set (\d+)/.exec(summary);
        expect(
          [fixpoint, declared, subtree, singletons].every((m) => m !== null),
          `deps:expo-catalog:check printed no size summary — it cannot have run:\n${summary.slice(-2000)}`,
        ).toBe(true);
        expect(Number(fixpoint![1]), 'the R1-R5 fixpoint reached almost nothing').toBeGreaterThan(
          100,
        );
        expect(
          Number(declared![1]),
          'no declared dependency was judged Expo-owned — the boundary assertions ranged over nothing',
        ).toBeGreaterThan(15);
        expect(
          Number(subtree![1]),
          'the resolution subtree walk saw only the direct dependencies (pnpm isolated-layout trap)',
        ).toBeGreaterThan(400);
        expect(
          Number(singletons![1]),
          'the singleton set is empty — the assertion ranged over nothing',
        ).toBeGreaterThan(40);
      },
      6 * 60_000,
    );

    rows('deps:expo-catalog:check:negative').skipIf(gate.skip)(
      'deps:expo-catalog:check — fails on an Expo-owned package moved out of catalog:expo [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(scaffold.projectDir, async (copy) => {
          await mutations.mutateExpoCatalogBoundary(copy, name);
          return runCommand('pnpm', ['run', 'deps:expo-catalog:check'], {
            cwd: path.join(copy, mobileDir(name)),
            timeout: 6 * 60_000,
          });
        });
        // EXIT 1, NOT MERELY NON-ZERO. This gate reserves 2 for "could not run"
        // — no `expo` installed, no workspace file, a catalog block it cannot
        // parse — and a copy whose `node_modules` did not come across would exit
        // 2 on every mutation, passing a bare non-zero assertion while proving
        // nothing. The two codes are the whole point of the contract
        // (`security-scanning.md` §1), so the row holds them apart.
        expect(
          result.exitCode,
          `expected a FAILED (1) verdict, not ${result.exitCode}:\n${result.output.slice(-3000)}`,
        ).toBe(1);
        // And it must be assertion [1] that fired, naming the package and the
        // rule that derived it — not some unrelated finding.
        const output = withoutCommandEcho(result.output);
        expect(output).toContain('[1] expo-router is Expo-owned');
        expect(output).toContain('Move it to catalog:expo');
      },
      10 * 60_000,
    );

    rows('deps:expo-catalog:check:exclusion-shape:negative').skipIf(gate.skip)(
      'deps:expo-catalog:check — fails when a singleton exclusion loses the workspace shape it rests on [negative]',
      async () => {
        // The singleton exclusion list ships into every project shape, but one of
        // its four entries describes a collision only a frontend importer creates.
        // That entry therefore records its precondition, and the staleness check
        // does not judge it where the precondition does not hold — otherwise the
        // gate is RED on arrival in every mobile-only scaffold, which is the "a
        // gate that ships red with no decision recorded is a gate someone mutes"
        // failure the design exists to avoid.
        //
        // The narrowing has to cut both ways or it is a mute button. This row
        // removes the `frontend/*` importers from a copy WITHOUT reinstalling, so
        // the two `react-refresh` copies are still on disk while the entry that
        // excuses them is inert — and the gate must report them.
        const scaffold = getScaffold();
        const result = await withMutatedCopy(scaffold.projectDir, async (copy) => {
          await mutations.mutateSingletonExclusionShape(copy);
          return runCommand('pnpm', ['run', 'deps:expo-catalog:check'], {
            cwd: path.join(copy, mobileDir(name)),
            timeout: 6 * 60_000,
          });
        });
        // 1, not merely non-zero: 2 is this gate's could-not-run, and a copy whose
        // `node_modules` did not come across would produce it on every mutation.
        expect(
          result.exitCode,
          `expected a FAILED (1) verdict, not ${result.exitCode}:\n${result.output.slice(-3000)}`,
        ).toBe(1);
        const output = withoutCommandEcho(result.output);
        // The finding, not just a failure — and the inert line beside it, which is
        // what proves the entry was withdrawn rather than never present.
        expect(output).toContain('react-refresh is Expo-owned');
        expect(output).toContain('resolves to 2 versions inside the mobile subtree');
        expect(output).toContain('not exercised in this workspace');
      },
      10 * 60_000,
    );

    // ── format:check ─────────────────────────────────────────────────────
    rows('format:check:positive').skipIf(gate.skip)(
      'format:check — passes; matched >0 files [positive]',
      async () => {
        const result = await mobileScript(getScaffold(), name, 'format:check');
        expect(
          result.exitCode,
          `mobile ${name} format:check failed:\n` + result.output.slice(-2000),
        ).toBe(0);
        // §6.4 no-op proof — prettier must have MATCHED files. A `.prettierignore`
        // (or glob) that swallowed the whole tree prints "No files matching the
        // pattern were found" and still exits 0 — a false pass.
        expect(
          /No files matching the pattern were found/i.test(result.output),
          `mobile ${name} format:check matched ZERO files — no-op (§6.4)`,
        ).toBe(false);
      },
      8 * 60_000,
    );

    rows('format:check:negative').skipIf(gate.skip)(
      'format:check — fails on a mis-indented file [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileFormat(copy, name);
            return runCommand('pnpm', ['run', 'format:check'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `mobile-${name}-format-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} format:check must FAIL on a mis-indented file`,
        ).not.toBe(0);
      },
      10 * 60_000,
    );

    // ── lint:code ────────────────────────────────────────────────────────
    rows('lint:code:positive').skipIf(gate.skip)(
      'lint:code — passes; files-linted > 0 (ESLint composition loads) [positive]',
      async () => {
        const scaffold = getScaffold();
        // Mirror the emitted `lint:code` gate exactly (`eslint . --max-warnings
        // 0`, fails on errors AND warnings) so exit 0 == the gate passes, plus
        // `--format json` (non-mutating) so the §6.4 no-op proof can count
        // linted files WITHOUT mutating the shared scaffold. A >0 count also
        // proves the mobile flat-config composition loaded (design §5.2).
        const result = await runCommand(
          'pnpm',
          ['exec', 'eslint', '.', '--max-warnings', '0', '--format', 'json'],
          {
            cwd: path.join(scaffold.projectDir, mobileDir(name)),
            timeout: 6 * 60_000,
          },
        );
        expect(
          result.exitCode,
          `mobile ${name} eslint reported findings on a clean scaffold:\n` +
            result.output.slice(-2000),
        ).toBe(0);
        expect(
          countEslintFiles(result),
          `mobile ${name} eslint linted 0 files — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      8 * 60_000,
    );

    rows('lint:code:no-unused-vars:negative').skipIf(gate.skip)(
      'lint:code — fails on a no-unused-vars violation [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileLintCode(copy, name);
            return runCommand('pnpm', ['run', 'lint:code'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `mobile-${name}-lint-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} lint:code must FAIL on a no-unused-vars violation`,
        ).not.toBe(0);
      },
      10 * 60_000,
    );

    rows('lint:code:test-filename:negative').skipIf(gate.skip)(
      'lint:code — fails on a misnamed test file (test-filename-pattern) [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileTestFilename(copy, name);
            return runCommand('pnpm', ['run', 'lint:code'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `mobile-${name}-filename-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} lint:code must FAIL on a test file whose name lacks ` +
            `the .unit/.integration/.e2e infix (Jest would silently skip it)`,
        ).not.toBe(0);
        // Pin the specific rule — a bare non-zero could be an unrelated error.
        expect(
          result.output,
          `the failure must be the local/test-filename-pattern rule:\n` +
            result.output.slice(-2000),
        ).toContain('test-filename-pattern');
      },
      10 * 60_000,
    );

    rows('lint:code:restricted-import:negative').skipIf(gate.skip)(
      'lint:code — fails on a forbidden route import (no-restricted-imports) [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileRestrictedImport(copy, name);
            return runCommand('pnpm', ['run', 'lint:code'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `mobile-${name}-import-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} lint:code must FAIL on a route importing a forbidden ` +
            `deep module path (thin-route import restriction)`,
        ).not.toBe(0);
        // Pin the specific rule — a bare non-zero could be an unrelated error
        // (e.g. import-x/no-unresolved). The failure MUST be the restriction rule.
        expect(
          result.output,
          `the failure must be the no-restricted-imports rule:\n` +
            result.output.slice(-2000),
        ).toContain('no-restricted-imports');
      },
      10 * 60_000,
    );

    rows('lint:code:color-literal:negative').skipIf(gate.skip)(
      'lint:code — fails on a hardcoded color literal (no-restricted-syntax) [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileColorLiteral(copy, name);
            return runCommand('pnpm', ['run', 'lint:code'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 6 * 60_000,
            });
          },
          { label: `mobile-${name}-color-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} lint:code must FAIL on a hardcoded color literal ` +
            `(token-discipline ban)`,
        ).not.toBe(0);
        // Pin the specific rule — the failure MUST be the color-literal ban.
        expect(
          result.output,
          `the failure must be the no-restricted-syntax rule:\n` +
            result.output.slice(-2000),
        ).toContain('no-restricted-syntax');
      },
      10 * 60_000,
    );

    /**
     * Lint one file of a mutated copy with `--format json` and count its
     * `import-x/order` findings. The file count must be 1, so a crashed or empty
     * run cannot pass for a clean 0.
     */
    async function importOrderFindings(
      mutate: (copy: string) => Promise<void>,
      file: string,
      label: string,
    ): Promise<number> {
      const result = await withMutatedCopy(
        getScaffold().projectDir,
        async (copy) => {
          await mutate(copy);
          return runCommand('pnpm', ['exec', 'eslint', file, '--format', 'json'], {
            cwd: path.join(copy, mobileDir(name)),
            timeout: 6 * 60_000,
          });
        },
        { label, excludeNodeModules: false },
      );
      expect(
        countEslintFiles(result),
        `mobile ${name} eslint must lint exactly ${file}:\n${result.output.slice(-2000)}`,
      ).toBe(1);
      return countEslintRule(result, 'import-x/order');
    }

    rows('lint:code:import-order-internal:negative').skipIf(gate.skip)(
      'lint:code — `@/` imports order as internal through import-x/internal-regex [negative]',
      async () => {
        const probe = mutations.MOBILE_IMPORT_ORDER_PROBE;
        expect(
          await importOrderFindings(
            (copy) => mutations.mutateMobileImportOrderProbe(copy, name),
            probe,
            `mobile-${name}-import-order-internal`,
          ),
          'an `@/` import above a `./` import is the configured order',
        ).toBe(0);
        expect(
          await importOrderFindings(
            async (copy) => {
              await mutations.mutateMobileImportOrderProbe(copy, name);
              await mutations.mutateMobileDropInternalRegex(copy, name);
            },
            probe,
            `mobile-${name}-import-order-internal-ctl`,
          ),
          'control: without the internal-regex setting `@/` is unknown and orders last',
        ).toBeGreaterThanOrEqual(1);
      },
      14 * 60_000,
    );

    rows('lint:code:import-order-layout:negative').skipIf(gate.skip)(
      'lint:code — the _layout.tsx override switches import-x/order off [negative]',
      async () => {
        const layout = 'src/app/_layout.tsx';
        expect(
          await importOrderFindings(
            (copy) => mutations.mutateMobileLayoutImportSwap(copy, name),
            layout,
            `mobile-${name}-import-order-layout`,
          ),
          'the override must silence import-x/order in _layout.tsx',
        ).toBe(0);
        expect(
          await importOrderFindings(
            async (copy) => {
              await mutations.mutateMobileLayoutImportSwap(copy, name);
              await mutations.mutateMobileDropLayoutOverride(copy, name);
            },
            layout,
            `mobile-${name}-import-order-layout-ctl`,
          ),
          'control: without the override the swapped imports are reported',
        ).toBeGreaterThanOrEqual(1);
      },
      14 * 60_000,
    );

    // ── test:unit (Jest, +coverage) ──────────────────────────────────────
    rows('test:unit:positive').skipIf(gate.skip)(
      'test:unit — passes; numTotalTests > 0 (+ architecture fitness) [positive]',
      async () => {
        const scaffold = getScaffold();
        // Run Jest with the scaffold's own unit config + `--json` so the §6.4
        // proof can read numTotalTests. `--coverage` mirrors the real
        // `test:unit` script (and its 90% gate); Jest writes the JSON report to
        // stdout and the human summary + coverage table to stderr.
        const result = await runCommand(
          'pnpm',
          [
            'exec',
            'jest',
            '--config',
            'jest.unit.config.js',
            '--coverage',
            '--json',
          ],
          {
            cwd: path.join(scaffold.projectDir, mobileDir(name)),
            timeout: 10 * 60_000,
          },
        );
        // THE MESSAGE READS `stderr`, NOT `output`, AND THAT IS THE WHOLE POINT OF
        // THE COMMENT ABOVE. Under `--json` the coverage report is a single
        // multi-hundred-kilobyte line on stdout, so tailing the COMBINED stream
        // printed 3000 characters of `statementMap` and nothing else — a failure
        // report in which the failure does not appear. The human summary, the suite
        // names, and the assertion diffs are all on stderr; `numFailedTests` from the
        // JSON names how many to look for.
        const report = extractJson(result.stdout);
        const failedCount =
          report && typeof report === 'object' && 'numFailedTests' in report
            ? String(report.numFailedTests)
            : 'unknown';
        expect(
          result.exitCode,
          `mobile ${name} test:unit failed (numFailedTests=${failedCount}); stderr tail:\n` +
            result.stderr.slice(-4000),
        ).toBe(0);
        expect(
          countTotalTests(result),
          `mobile ${name} test:unit ran 0 tests — no-op (§6.4)`,
        ).toBeGreaterThan(0);
      },
      12 * 60_000,
    );

    rows('test:unit:negative').skipIf(gate.skip)(
      'test:unit — fails on a failing unit test [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileTestUnit(copy, name);
            return runCommand('pnpm', ['run', 'test:unit'], {
              cwd: path.join(copy, mobileDir(name)),
              timeout: 10 * 60_000,
            });
          },
          { label: `mobile-${name}-testunit-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} test:unit must FAIL on a failing unit test`,
        ).not.toBe(0);
        // A bare non-zero exit CANNOT tell the two failure modes apart, and this
        // row passed vacuously for exactly that reason while the mobile template
        // was missing jest-expo's required `@react-native/jest-preset` peer: Jest
        // died at preset load, before any test file, and still exited non-zero.
        // Pin the failure's SHAPE — a NAMED test failed:
        //
        //  A. the gate fired — Jest collected and ran the injected test, and the
        //     assertion inside it failed. Only then can the test's NAME appear.
        //  B. Jest never started — missing preset peer, broken transform, bad
        //     config. Jest reports `Test suite failed to run` against the file
        //     PATH (it never learned the file's test names) or dies before
        //     touching it at all, and never reaches a per-test summary.
        //
        // Both pins below are absent under B, so B reddens this row instead of
        // passing it. The heading string lives with the mutation, so the fixture
        // and this assertion cannot drift.
        expect(
          result.output,
          `test:unit exited non-zero but Jest never named the injected test — ` +
            `the run failed BEFORE executing it (missing preset peer, broken ` +
            `transform, bad config), so this row proves nothing about the gate:\n` +
            result.output.slice(-3000),
        ).toContain(mutations.MOBILE_TEST_UNIT_PROBE.failureHeading);
        // Independent second pin: Jest reached its per-TEST tally with a failure
        // in it. A suite that fails to run reports `Tests: 0 total` with no
        // failed count, so this cannot be satisfied by a bootstrap crash either.
        expect(
          result.output,
          `Jest's summary reports no FAILED test — the run did not get far ` +
            `enough to tally tests:\n` + result.output.slice(-3000),
        ).toMatch(/Tests:.*\d+ failed/);
      },
      12 * 60_000,
    );

    // ── test:unit — PD-253's 1.5 floor and font coverage ─────────────────
    // Each runs the ONE scaffolded test file the mutation targets, from Jest's
    // JSON report: the row is red unless that file ran, the named test in it
    // failed, and its failure names the planted defect. `test:unit:positive` runs
    // both files green inside the whole suite.
    const typeRow = (
      key: string,
      title: string,
      probe: { file: string; test: string },
      mutate: (copy: string) => Promise<void>,
      finding: string,
      absent?: string,
    ): void => {
      rows(key).skipIf(gate.skip)(
        title,
        async () => {
          const scaffold = getScaffold();
          const result = await withMutatedCopy(
            scaffold.projectDir,
            async (copy) => {
              await mutate(copy);
              return runCommand(
                'pnpm',
                [
                  'exec',
                  'jest',
                  '--config',
                  'jest.unit.config.js',
                  '--json',
                  probe.file,
                ],
                {
                  cwd: path.join(copy, mobileDir(name)),
                  timeout: 10 * 60_000,
                },
              );
            },
            {
              label: `mobile-${name}-${key.replace(/:/g, '-')}`,
              excludeNodeModules: false,
            },
          );
          expect(
            result.exitCode,
            `jest must FAIL on the mutation:\n${result.stderr.slice(-3000)}`,
          ).toBe(1);
          const verdict = assertionVerdict(result, probe.file, probe.test);
          expect(
            verdict?.status,
            `${probe.file} must run "${probe.test}" and fail it:\n` +
              result.stderr.slice(-3000),
          ).toBe('failed');
          expect(verdict?.failureMessages.join('\n')).toContain(finding);
          if (absent !== undefined) {
            expect(verdict?.failureMessages.join('\n')).not.toContain(absent);
          }
        },
        12 * 60_000,
      );
    };

    typeRow(
      'test:unit:line-height-floor:negative',
      'test:unit — refuses a leading token below 1.5 [negative]',
      mutations.MOBILE_TYPE_PROBES.lineHeightFloor,
      (copy) => mutations.mutateMobileLeadingBelowFloor(copy, name),
      mutations.MOBILE_TYPE_PROBES.lineHeightFloor.finding,
    );

    typeRow(
      'test:unit:font-coverage:negative',
      'test:unit — refuses a bundled Latin face without French U+202F, ' +
        'holding the allowance to its own face [negative]',
      mutations.MOBILE_TYPE_PROBES.fontCoverage,
      (copy) => mutations.mutateMobileFaceWithoutNnbsp(copy, name),
      `fr ${mutations.MOBILE_TYPE_PROBES.fontCoverage.face}: U+202F`,
      `${mutations.MOBILE_TYPE_PROBES.fontCoverage.allowedFace}: U+202F`,
    );

    // ── build (expo export — JS/Metro/babel/Uniwind bundle) ──────────────
    rows('build:positive').skipIf(gate.skip)(
      'build — expo export emits a Hermes bundle [positive]',
      async () => {
        const scaffold = getScaffold();
        const appDir = path.join(scaffold.projectDir, mobileDir(name));
        // The JS "build": `expo export` runs Metro over the `expo-router/entry`
        // graph (babel-preset-expo + `react-native-worklets/plugin` + Uniwind's
        // Metro transform) and emits a Hermes bundle. DETERMINISTIC + OFFLINE
        // (no live registry — unlike the exempt `expo-doctor` below), so it
        // belongs in the acceptance tier: this is the gate that catches an Expo
        // SDK bump breaking the entry point / babel / metro / plugin graph.
        // The output BUNDLE goes to an OS-temp dir (never written into the shared
        // scaffold); any incidental Metro/.expo cache Metro drops in the app dir
        // is a tolerated idempotent artifact per the read-only contract — the
        // same as the sibling format/lint/test:unit positive checks, which also
        // run in place against the shared app dir.
        const outDir = await mkdtemp(
          path.join(tmpdir(), `cga-mobile-${name}-export-`),
        );
        try {
          const result = await runCommand(
            'pnpm',
            [
              'exec',
              'expo',
              'export',
              '--platform',
              'ios',
              '--output-dir',
              outDir,
            ],
            { cwd: appDir, timeout: 10 * 60_000 },
          );
          expect(
            result.exitCode,
            `mobile ${name} expo export failed:\n` + result.output.slice(-3000),
          ).toBe(0);
          // §6.4 no-op proof — a real Hermes bundle must exist. An export that
          // silently emitted nothing (bad entry / empty graph) would exit 0 and
          // vacuously pass without this.
          const iosBundles = await readdir(
            path.join(outDir, '_expo', 'static', 'js', 'ios'),
          ).catch(() => [] as string[]);
          expect(
            iosBundles.some((f) => f.endsWith('.hbc')),
            `mobile ${name} expo export emitted no Hermes bundle — no-op (§6.4)`,
          ).toBe(true);
          // gco-devkit#215 — a bundle EXISTING is not a bundle carrying the
          // app's design tokens. `metro.config.js`'s `cssEntryFile` only tells
          // Uniwind where `src/global.css` is; the root layout's import is what
          // puts it in the module graph. Without it the export still exits 0
          // with a ~6 MB Hermes bundle and prints nothing, so every assertion
          // above passes while the app's styling is inert. Assert the tokens
          // themselves reached the bundle.
          const bundleTokens = await readBundleTokens(outDir, iosBundles);
          for (const token of GLOBAL_CSS_ONLY_TOKENS) {
            expect(
              bundleTokens.includes(token),
              `mobile ${name} Hermes bundle carries no '${token}' — the ` +
                'Tailwind token entry (src/global.css) is outside the module ' +
                'graph; check the root layout still imports it ' +
                '(mobile/styling.md §1, gco-devkit#215)',
            ).toBe(true);
          }
        } finally {
          await rm(outDir, { recursive: true, force: true });
        }
      },
      12 * 60_000,
    );

    rows('build:token-graph:negative').skipIf(gate.skip)(
      'build — a bundle without the token entry keeps exiting 0 [negative]',
      async () => {
        const scaffold = getScaffold();
        const { exitCode, bundles, tokens } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileTokenEntryImport(copy, name);
            const outDir = await mkdtemp(
              path.join(tmpdir(), `cga-mobile-${name}-export-tokens-`),
            );
            try {
              const run = await runCommand(
                'pnpm',
                [
                  'exec',
                  'expo',
                  'export',
                  '--platform',
                  'ios',
                  '--output-dir',
                  outDir,
                ],
                { cwd: path.join(copy, mobileDir(name)), timeout: 10 * 60_000 },
              );
              const bundles = await readdir(
                path.join(outDir, '_expo', 'static', 'js', 'ios'),
              ).catch(() => [] as string[]);
              return {
                exitCode: run.exitCode,
                output: run.output,
                bundles,
                tokens: await readBundleTokens(outDir, bundles),
              };
            } finally {
              await rm(outDir, { recursive: true, force: true });
            }
          },
          { label: `mobile-${name}-build-tokens-neg`, excludeNodeModules: false },
        );
        // The defect is SILENT, so this negative inverts the usual shape: the
        // export must still SUCCEED. Asserting a non-zero exit here would be
        // asserting the opposite of what gco-devkit#215 describes, and would go
        // green on any unrelated Metro failure.
        expect(
          exitCode,
          `mobile ${name} expo export must still exit 0 without the token ` +
            'entry import — the whole point of #215 is that nothing reports',
        ).toBe(0);
        // §6.4 no-op proof, and it is load-bearing HERE in a way it is not in a
        // normal negative: every assertion below is an ABSENCE. `readdir` on a
        // missing directory falls back to `[]`, `readBundleTokens([])` then
        // returns `[]`, and each `includes` is false — so a row that read
        // ZERO bundles passes while the tokens are sitting in the bundle it
        // never opened. Pin that a Hermes bundle was really read first.
        expect(
          bundles.some((f) => f.endsWith('.hbc')),
          `mobile ${name} export emitted no Hermes bundle under ` +
            '`_expo/static/js/ios` — the token assertions below would hold ' +
            'vacuously against a bundle list that was never read (§6.4)',
        ).toBe(true);
        for (const token of GLOBAL_CSS_ONLY_TOKENS) {
          expect(
            tokens.includes(token),
            `mobile ${name} bundle still carries '${token}' after the token ` +
              'entry import was removed — the positive assertion above cannot ' +
              'be distinguishing a wired pipeline from an unwired one',
          ).toBe(false);
        }
      },
      14 * 60_000,
    );

    rows('build:negative').skipIf(gate.skip)(
      'build — fails on an unresolvable import [negative]',
      async () => {
        const scaffold = getScaffold();
        const result = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileBuild(copy, name);
            const outDir = await mkdtemp(
              path.join(tmpdir(), `cga-mobile-${name}-export-neg-`),
            );
            try {
              return await runCommand(
                'pnpm',
                [
                  'exec',
                  'expo',
                  'export',
                  '--platform',
                  'ios',
                  '--output-dir',
                  outDir,
                ],
                { cwd: path.join(copy, mobileDir(name)), timeout: 10 * 60_000 },
              );
            } finally {
              await rm(outDir, { recursive: true, force: true });
            }
          },
          { label: `mobile-${name}-build-neg`, excludeNodeModules: false },
        );
        expect(
          result.exitCode,
          `mobile ${name} expo export must FAIL on an unresolvable import`,
        ).not.toBe(0);
        // Pin the failure — a bare non-zero could be unrelated. Metro reports an
        // "Unable to resolve module" error for the injected broken import.
        expect(
          result.output,
          `the failure must be Metro's unable-to-resolve error:\n` +
            result.output.slice(-2000),
        ).toMatch(/Unable to resolve module/i);
      },
      14 * 60_000,
    );

    // ── build — the release build's Sentry upload (gco-devkit#982) ────────
    rows('build:sentry-cli:positive').skipIf(gate.skip)(
      'build — every Sentry upload step finds a sentry-cli that runs, from the app [positive]',
      async () => {
        const appDir = path.join(getScaffold().projectDir, mobileDir(name));
        // How @sentry/react-native 7.11 finds the CLI on a release build. None
        // of `android/` and `ios/` holds a `node_modules`, so resolving from
        // either is resolving from the app directory:
        //  - Android, `sentry.gradle` `resolveSentryCliPackagePath`: a bare
        //    `require.resolve('@sentry/cli/package.json')` run in `android/`;
        //    when it prints nothing the task runs
        //    `<app>/node_modules/@sentry/cli/bin/sentry-cli`.
        //  - iOS, "Upload Debug Symbols to Sentry" (`sentry-xcode-debug-files.sh`)
        //    and "Bundle React Native code and images" (`sentry-xcode.sh`): the
        //    same bare resolve from `ios/`, under `set -e` in the first.
        const resolved = await runCommand(
          'node',
          ['--print', "require('path').dirname(require.resolve('@sentry/cli/package.json'))"],
          { cwd: appDir, timeout: 60_000 },
        );
        expect(
          resolved.exitCode,
          `mobile ${name}: @sentry/cli does not resolve from the app:\n${resolved.output.slice(-1500)}`,
        ).toBe(0);
        const resolvedDir = resolved.stdout.trim();
        const sdk = await runCommand(
          'node',
          ['--print', "require.resolve('@sentry/react-native/package.json')"],
          { cwd: appDir, timeout: 60_000 },
        );
        expect(sdk.exitCode, sdk.output.slice(-1500)).toBe(0);
        const sdkManifest = JSON.parse(
          await readFile(sdk.stdout.trim(), 'utf-8'),
        ) as { dependencies?: Record<string, string> };
        const pinned = sdkManifest.dependencies?.['@sentry/cli'];
        expect(pinned, '@sentry/react-native pins @sentry/cli').toMatch(/^\d+\.\d+\.\d+$/);
        for (const cli of [
          path.join(resolvedDir, 'bin', 'sentry-cli'),
          path.join(appDir, 'node_modules', '@sentry', 'cli', 'bin', 'sentry-cli'),
        ]) {
          expect(await isFile(cli), `mobile ${name}: no ${cli}`).toBe(true);
          const version = await runCommand(cli, ['--version'], { cwd: appDir, timeout: 60_000 });
          expect(
            version.exitCode,
            `mobile ${name}: ${cli} does not run:\n${version.output.slice(-1500)}`,
          ).toBe(0);
          // The CLI the SDK release was built against, not merely one that runs.
          expect(version.stdout).toContain(`sentry-cli ${String(pinned)}`);
        }
      },
      3 * 60_000,
    );

    // ── eas-build-pre-install ────────────────────────────────────────────
    rows('eas-build-pre-install:positive').skipIf(gate.skip)(
      'eas-build-pre-install — the hook, then prebuild: every language gets its native strings [positive]',
      async () => {
        const { prebuilds, written, strings, tags } = await withNativeKeysCommitted(
          { scaffold: getScaffold(), name, label: `mobile-${name}-eas-order`, installed: false },
          async ({ copy, appDir, tags }) => {
            // EAS runs `<package manager> run eas-build-pre-install` in the
            // app directory, before its own install (`utils/hooks.ts`,
            // `common/setup.ts`), on a tree with no `node_modules`.
            //
            // pnpm 11 installs by itself before `pnpm run` when `node_modules`
            // is missing (`verify-deps-before-run`), before the hook writes the
            // builder's registry credential (gco-devkit#977). The scaffold's
            // `eas.json` turns it off in every profile, and EAS gives a build
            // its profile's `env`; the row runs with the preview profile's, so
            // the install it sees is the one the script runs.
            const eas = JSON.parse(await readFile(path.join(appDir, 'eas.json'), 'utf-8')) as {
              build: Record<string, { env?: Record<string, string> }>;
            };
            const profileEnv = eas.build['preview']?.env ?? {};
            expect(profileEnv['pnpm_config_verify_deps_before_run']).toBe('false');
            const hook = await runCommand('pnpm', ['run', 'eas-build-pre-install'], {
              cwd: appDir,
              timeout: 10 * 60_000,
              env: profileEnv,
            });
            // Asserted here, before prebuild: with no install there is no
            // `expo` to prebuild with, and the row must fail on the hook.
            expect(
              hook.exitCode,
              `mobile ${name} eas-build-pre-install failed:\n${hook.output.slice(-3000)}`,
            ).toBe(0);
            // The hook installed the workspace itself: pnpm's summary of the
            // packages it added (`<dir> | +<n> +++…`), never `Already up to date`.
            const hookOutput = withoutCommandEcho(hook.output);
            expect(hookOutput).toMatch(/^\S+\s+\|\s+\+\d+ \++/m);
            expect(hookOutput).not.toContain('Already up to date');
            expect(
              await isFile(path.join(copy, 'node_modules', '.modules.yaml')),
              'no node_modules/.modules.yaml after the hook',
            ).toBe(true);
            // §6.4 — the hook's sync did the writing: it reports a count, and
            // the copy held no built file when it started.
            expect(hookOutput).toMatch(/i18n sync: [1-9]\d* written/);
            const prebuilds = {
              ios: await easPrebuild(appDir, 'ios'),
              android: await easPrebuild(appDir, 'android'),
            };
            const supporting = await iosSupportingDir(appDir);
            const res = await androidResDir(appDir);
            const strings: Record<string, { ios: string; android: string }> = {};
            for (const tag of tags) {
              strings[tag] = {
                ios: await readFile(
                  path.join(supporting, `${tag}.lproj`, 'InfoPlist.strings'),
                  'utf-8',
                ).catch(() => ''),
                android: await readFile(
                  path.join(res, `values-b+${tag.replaceAll('-', '+')}`, 'strings.xml'),
                  'utf-8',
                ).catch(() => ''),
              };
            }
            return { prebuilds, written: await nativeStringDirs(appDir), strings, tags };
          },
        );
        for (const platform of ['ios', 'android'] as const) {
          const prebuild = prebuilds[platform];
          expect(
            prebuild.exitCode,
            `mobile ${name} expo prebuild --platform ${platform} failed:\n${prebuild.output.slice(-3000)}`,
          ).toBe(0);
          expect(prebuild.output).not.toContain(LOCALE_FILE_WARNING);
        }
        // Counted, not sampled: Expo's iOS writer returns at the first language
        // whose map is empty, so a language missing its strings takes every
        // later one with it.
        expect(tags.length).toBeGreaterThan(1);
        expect(written.ios).toEqual(tags.map((tag) => `${tag}.lproj`).sort());
        expect(written.android).toEqual(
          tags.map((tag) => `values-b+${tag.replaceAll('-', '+')}`).sort(),
        );
        const { ios, android } = mutations.MOBILE_NATIVE_KEYS;
        for (const tag of tags) {
          expect(strings[tag]?.ios, `${tag}: InfoPlist.strings`).toBe(
            `${ios.name} = "${mutations.mobileNativeString('ios', tag)}";`,
          );
          expect(strings[tag]?.android, `${tag}: strings.xml`).toContain(
            `<string name="${android.name}">"${mutations.mobileNativeString('android', tag)}"</string>`,
          );
        }
      },
      20 * 60_000,
    );

    rows('eas-build-pre-install:negative').skipIf(gate.skip)(
      'eas-build-pre-install — a sync in eas-build-post-install runs after prebuild: exit 0, no native strings [negative]',
      async () => {
        const { scripts, prebuilds, postInstall, syncedTooLate, written } =
          await withNativeKeysCommitted(
            {
              scaffold: getScaffold(),
              name,
              label: `mobile-${name}-eas-order-neg`,
              installed: true,
            },
            async ({ copy, appDir }) => {
              await mutations.mutateMobileEasSyncAfterPrebuild(copy, name);
              const { scripts } = JSON.parse(
                await readFile(path.join(appDir, 'package.json'), 'utf-8'),
              ) as { scripts: Record<string, string> };
              // EAS's order with no pre-install hook: its install (the copy
              // is installed), prebuild, then the post-install hook.
              const prebuilds = {
                ios: await easPrebuild(appDir, 'ios'),
                android: await easPrebuild(appDir, 'android'),
              };
              const postInstall = await runCommand(
                'pnpm',
                ['run', 'eas-build-post-install'],
                { cwd: appDir, timeout: 6 * 60_000 },
              );
              return {
                scripts,
                prebuilds,
                postInstall,
                syncedTooLate: await isFile(path.join(appDir, 'native-strings', 'en.json')),
                // Throws unless both native projects were generated, so the
                // empty lists asserted below are read from real projects.
                written: await nativeStringDirs(appDir),
              };
            },
          );
        expect(scripts['eas-build-pre-install']).toBeUndefined();
        expect(scripts['eas-build-post-install']).toBe(mutations.MOBILE_EAS_POST_INSTALL_SYNC);
        // The defect is SILENT: prebuild warns and exits 0. A non-zero
        // assertion here would be the opposite of what gco-devkit#933 describes.
        for (const platform of ['ios', 'android'] as const) {
          const prebuild = prebuilds[platform];
          expect(
            prebuild.exitCode,
            `mobile ${name} expo prebuild --platform ${platform} must still exit 0:\n${prebuild.output.slice(-3000)}`,
          ).toBe(0);
          expect(prebuild.output).toContain(`${LOCALE_FILE_WARNING} en`);
        }
        // The old hook does sync, after the native projects are written.
        expect(
          postInstall.exitCode,
          `mobile ${name} eas-build-post-install failed:\n${postInstall.output.slice(-3000)}`,
        ).toBe(0);
        expect(syncedTooLate).toBe(true);
        expect(written).toEqual({ ios: [], android: [] });
      },
      20 * 60_000,
    );

    // Throws at collection if `RUN_ROWS.mobile` declares a row this file does
    // not register — the matrix derives mobile's checks from that table.
    rows.assertComplete();
  });
}

describe('run — mobile checks per-instance (full-multi-stack, §6.7) [run]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    const shared = await loadSharedScaffolds();
    scaffold = shared.fullMultiStack;
    // Both apps import the generated API clients (`src/utils/api-clients.ts`),
    // which `lint:code`, `test:unit` and `build` read, and every copy below is
    // made from this scaffold: prime them first, as `create` does.
    await primeGeneratedClients(scaffold);
  }, 12 * 60_000);
  // §6.7 — both mobile apps in full-multi-stack are asserted, the second
  // through the reduced per-instance battery (see the header). The shared
  // scaffold is installed once by globalSetup and read-only across files.
  mobileChecks(() => scaffold, 'rider', 'full');
  mobileChecks(() => scaffold, 'driver', 'per-instance');
});
