/**
 * run — mobile `expo export` to Hermes bytecode (execution plan §6.3 mobile
 * `build` rows, §6.4; gco-devkit#215, gco-devkit#1311).
 *
 *  | check        | positive + no-op proof                 | negative              |
 *  |--------------|----------------------------------------|-----------------------|
 *  | build        | expo export emits a Hermes bundle      | root layout's         |
 *  | (expo export)| (>0 .hbc; Metro/babel/Uniwind assemble)| `import '../global    |
 *  |              | AND the bundle carries tokens that     | .css'` deleted —      |
 *  |              | exist only in src/global.css           | asserts EXIT 0 with   |
 *  |              |                                        | the tokens GONE       |
 *
 * The two rows are `RUN_ROWS.mobile` rows (`HERMES_EXPORT_ROW_KEYS`), split out
 * of `run-mobile-checks` because they need a host requirement the rest of the
 * family does not: `expo export` compiles the bundle with the `hermesc`
 * react-native's `hermes-compiler` ships, and its only Linux build is x86-64.
 * Each row first runs that binary (`harness/hermes-host.ts`); on a host that
 * cannot, such as an arm64 Linux host without x86 emulation, the row FAILS with
 * a message naming the requirement and gco-devkit#1311. It never skips, and it
 * never exports without bytecode: the bundle the app ships is bytecode, so a
 * `--no-bytecode` export would prove a different artefact. The unresolvable-
 * import negative (`build:negative`) stays in `run-mobile-checks`, since Metro
 * fails on it before hermesc runs.
 *
 * The describe titles are `run-mobile-checks`' own, so a row's name does not
 * depend on the file.
 *
 * §6.7 — the first app (`rider`) runs both rows; the later one (`driver`) runs
 * the positive only, the end-to-end exercise of that app's Metro / `app.config`
 * / bundle identity (see `run-mobile-checks`' per-instance table).
 */

import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  HERMES_EXPORT_ROW_KEYS,
  loadSharedScaffolds,
  makeScenarioDir,
  mobileDir,
  mutations,
  primeGeneratedClients,
  requireCapabilities,
  rowGate,
  runCommand,
  withMutatedCopy,
  type GeneratedScaffold,
  type InstanceBattery,
} from '../harness/index.js';
import { assertHermesBytecodeHost } from '../harness/hermes-host.js';

// The same prerequisites as `run-mobile-checks`: `expo export` is pure Node.
// The host requirement is not a capability, so it cannot turn into a skip: each
// row asserts it (`hermesHost`) and fails on a host that does not meet it.
const gate = requireCapabilities('node', 'pnpm');

/** One `hermesc -version` per app, shared by the rows that export it. */
const hostChecks = new Map<string, Promise<void>>();

/**
 * Throw unless this host runs the `hermesc` that `expo export` picks for app
 * `name` — before the export, so a host that cannot fails in seconds with the
 * requirement named instead of minutes later inside Metro's serializer.
 * Memoized per app, rejection included.
 */
function hermesHost(scaffold: GeneratedScaffold, name: string): Promise<void> {
  const appDir = path.join(scaffold.projectDir, mobileDir(name));
  let check = hostChecks.get(appDir);
  if (!check) {
    check = assertHermesBytecodeHost(appDir);
    hostChecks.set(appDir, check);
  }
  return check;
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

/**
 * Register the Hermes bytecode rows of ONE mobile instance. Both keys are
 * queried first and unconditionally — `rows.runs` is what records a row as
 * registered-or-not, and `assertComplete()` requires every row in this file's
 * scope to have been asked about. An instance that runs neither registers no
 * `describe` at all.
 */
function mobileHermesExport(
  getScaffold: () => GeneratedScaffold,
  name: string,
  battery: InstanceBattery,
): void {
  const rows = rowGate('mobile', it, { battery, only: HERMES_EXPORT_ROW_KEYS });
  const runsPositive = rows.runs('build:positive');
  const runsTokenGraph = rows.runs('build:token-graph:negative');
  rows.assertComplete();
  if (!runsPositive && !runsTokenGraph) return;

  describe(`mobile "${name}"`, () => {
    if (runsPositive) it.skipIf(gate.skip)(
      'build — expo export emits a Hermes bundle [positive]',
      async () => {
        const scaffold = getScaffold();
        await hermesHost(scaffold, name);
        const appDir = path.join(scaffold.projectDir, mobileDir(name));
        // The JS "build": `expo export` runs Metro over the `expo-router/entry`
        // graph (babel-preset-expo + `react-native-worklets/plugin` + Uniwind's
        // Metro transform) and emits a Hermes bundle. DETERMINISTIC + OFFLINE
        // (no live registry — unlike `expo-doctor`, exempt in `run-mobile-checks`), so it
        // belongs in the acceptance tier: this is the gate that catches an Expo
        // SDK bump breaking the entry point / babel / metro / plugin graph.
        // The output BUNDLE goes to a scenario dir in the suite base (never written
        // into the shared scaffold; Expo copies assets into it from the pnpm store,
        // and such a copy lives in the suite base, gco-devkit#536); any incidental Metro/.expo cache Metro drops in the app dir
        // is a tolerated idempotent artifact per the read-only contract — the
        // same as the format/lint/test:unit positive checks in `run-mobile-checks`, which also
        // run in place against the shared app dir.
        const outDir = await makeScenarioDir(`mobile-${name}-export`);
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
          await cleanupDir(outDir);
        }
      },
      12 * 60_000,
    );

    if (runsTokenGraph) it.skipIf(gate.skip)(
      'build — a bundle without the token entry keeps exiting 0 [negative]',
      async () => {
        const scaffold = getScaffold();
        await hermesHost(scaffold, name);
        const { exitCode, bundles, tokens } = await withMutatedCopy(
          scaffold.projectDir,
          async (copy) => {
            await mutations.mutateMobileTokenEntryImport(copy, name);
            const outDir = await makeScenarioDir(`mobile-${name}-export-tokens`);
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
              await cleanupDir(outDir);
            }
          },
          { label: `mobile-${name}-build-tokens-neg` },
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
  });
}

describe('run — mobile checks per-instance (full-multi-stack, §6.7) [run]', () => {
  let scaffold: GeneratedScaffold;
  beforeAll(async () => {
    if (gate.skip) return;
    scaffold = (await loadSharedScaffolds()).fullMultiStack;
    // Both apps import the generated API clients (`src/utils/api-clients.ts`),
    // which the export bundles, and the negative's copy is made from this
    // scaffold: prime them first, as `create` does.
    await primeGeneratedClients(scaffold);
  }, 12 * 60_000);
  // §6.7 — the same two instances as `run-mobile-checks`, the second through the
  // reduced per-instance battery.
  mobileHermesExport(() => scaffold, 'rider', 'full');
  mobileHermesExport(() => scaffold, 'driver', 'per-instance');
});
