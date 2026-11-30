/**
 * The registry's engine columns, probed live: workerd, Chromium and Gecko print now what their committed verdicts
 * (`registry/probe/<engine>.json`) say, both ways, on the build each names, started under their default locale,
 * a German one and a Czech one, each judged against a second run under `SECOND_DEFAULT` (decisions.md PD-141);
 * `ny`'s and `iu`'s dates format with their `format_locale` inside workerd itself (phase-5-registry.md step 7);
 * and `createComparator` sorts `ny` in root order inside a workerd started under Czech. Node's column is re-probed in
 * `registry.integration.test.ts`; Hermes is re-probed at release (decisions.md PD-05).
 *
 * WebKit is held to its build, not re-probed (decisions.md PD-70). Its verdicts are measured on macOS, the WebKit
 * Safari users run; Playwright's Linux WebKit is another port and prints differently under the same version
 * string. So this checks that Playwright's WebKit is still the build `webkit.json` names: its version and
 * Playwright's browser revision (`webkit 27.2 (playwright webkit v2388)`), because Playwright ships new WebKit
 * builds under an unchanged version string. A Playwright bump that moves WebKit fails until WebKit is re-probed
 * on macOS. `registry.integration.test.ts` holds the committed WebKit verdicts to `capabilities` both ways.
 *
 * The engines come from `probe-engines/`, which pins them outside gco-devkit's install:
 *
 *   pnpm -C packages/i18n/probe-engines install --frozen-lockfile
 *   pnpm -C packages/i18n/probe-engines exec playwright install chromium webkit firefox
 *   pnpm -C packages/i18n test:engines
 *
 * A bump of either pin fails here until the verdicts are re-probed (README "Re-probing the engines").
 */
import { build } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { SECOND_DEFAULT, fetchFromWorkerd, playwrightBuild, runNode, runPlaywright, runWorkerd } from '../../scripts/probe/engines.ts';
import type { EngineRun } from '../../scripts/probe/engines.ts';
import { buildInputs } from '../../scripts/probe/judge.ts';
import { CLDR_SNAPSHOT, PROBE_DIR, REGISTRY_YAML, openCldr, pinnedFormatjs, registryCodes, toResult } from '../../scripts/registry-probe.ts';
import type { CommittedProbe } from '../../scripts/registry-probe.ts';
import { CAPABILITY_SETS } from '../../src/registry/sets.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINES_DIR = path.join(packageRoot, 'probe-engines', 'node_modules');
const WORKERD = path.join(ENGINES_DIR, '.bin', 'workerd');

/** One engine takes up to 3 s here; a cold browser launch on a loaded runner is far slower. */
const ENGINE_TIMEOUT_MS = 180_000;

const LIVE_ENGINES = ['workerd', 'chromium', 'gecko'] as const;
type LiveEngine = (typeof LIVE_ENGINES)[number] | 'webkit';

const cldr = openCldr(CLDR_SNAPSHOT);
const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
const { inputs } = buildInputs(codes, scripts, cldr);
const reference = runNode(codes, inputs).raw;
const formatjs = pinnedFormatjs(codes, inputs, { cldr });

function committed(engine: LiveEngine): CommittedProbe {
  return JSON.parse(readFileSync(path.join(PROBE_DIR, `${engine}.json`), 'utf8')) as CommittedProbe;
}

/** The compatibility date the committed workerd column was probed at. */
function workerdCompatibilityDate(): string {
  const date = /\(compatibility date (\d{4}-\d{2}-\d{2})\)$/.exec(committed('workerd').build)?.[1];
  if (date === undefined) throw new Error(`registry/probe/workerd.json names no compatibility date: ${committed('workerd').build}`);
  return date;
}

function requireEngines(): void {
  if (!existsSync(path.join(ENGINES_DIR, 'playwright')) || !existsSync(WORKERD)) {
    throw new Error(
      `the engines are not installed in ${ENGINES_DIR}: run pnpm -C packages/i18n/probe-engines install --frozen-lockfile, ` +
        'then pnpm -C packages/i18n/probe-engines exec playwright install chromium webkit firefox',
    );
  }
}

/** Probe `engine` live; `locale` starts it under that default locale (`LC_ALL` for workerd, the context's locale for a browser). */
async function probeLive(engine: (typeof LIVE_ENGINES)[number], locale?: string): Promise<EngineRun> {
  requireEngines();
  if (engine === 'workerd') {
    const lcAll = locale === undefined ? undefined : `${locale.replace('-', '_')}.UTF-8`;
    return runWorkerd(WORKERD, workerdCompatibilityDate(), codes, inputs, lcAll);
  }
  return runPlaywright(ENGINES_DIR, engine === 'gecko' ? 'firefox' : engine, codes, inputs, locale);
}

/** The engine's run under the second default locale, which every judgement here compares with (decisions.md PD-141). */
const secondRuns = new Map<string, Promise<EngineRun>>();
function secondRun(engine: (typeof LIVE_ENGINES)[number]): Promise<EngineRun> {
  const running = secondRuns.get(engine) ?? probeLive(engine, SECOND_DEFAULT.locale);
  secondRuns.set(engine, running);
  return running;
}

/** What `run` and the engine's second run judge to, set against the committed verdicts and the sets that moved. */
async function againstCommitted(engine: (typeof LIVE_ENGINES)[number], run: EngineRun, under: string): Promise<string[]> {
  const probe = committed(engine);
  const second = await secondRun(engine);
  expect(second.raw.defaultLocale).toBe(probe.secondDefaultLocale);
  expect(second.build).toBe(run.build);
  const live = toResult(engine, run, { codes, cldr, reference, wallMs: 0, second: second.raw, formatjs: await formatjs });
  expect(Object.keys(live.verdicts).sort()).toEqual(Object.keys(probe.verdicts).sort());
  const differing: string[] = [];
  for (const code of codes) {
    CAPABILITY_SETS.forEach((set, i) => {
      if (live.verdicts[code]?.[set] !== probe.verdicts[code]?.[i]) {
        differing.push(`${code}.${set}: committed ${String(probe.verdicts[code]?.[i])}, ${under} ${String(live.verdicts[code]?.[set])}`);
      }
    });
    const moved = (live.moved[code] ?? []).join(',');
    const recorded = (probe.moved[code] ?? []).join(',');
    if (moved !== recorded) differing.push(`${code}: committed as moving [${recorded}], ${under} [${moved}]`);
  }
  return differing;
}

/** How WebKit's column is re-probed: on macOS, never on Linux (decisions.md PD-70). */
const WEBKIT_REPROBE =
  'on macOS: node scripts/registry-probe.ts run webkit --cldr "$CLDR" --out webkit.json --formatjs node_modules ' +
  '--playwright "$PWD/probe-engines/node_modules", ' +
  'then registry-probe.ts write and pnpm registry:build (README "Re-probing the engines")';

describe.each(LIVE_ENGINES)('%s, probed live', (engine) => {
  it(
    'prints what its committed verdicts say, both ways, on the build they name',
    async () => {
      const probe = committed(engine);
      const run = await probeLive(engine);
      expect(run.build, `the ${engine} column was probed on another build: re-run registry:probe`).toBe(probe.build);
      expect(await againstCommitted(engine, run, 'now')).toEqual([]);
    },
    ENGINE_TIMEOUT_MS,
  );

  // portfolio/rules/i18n.md §4: a verdict that follows the engine's default locale is not a capability. German
  // sorts in root order and selects plurals as English does; Czech tailors its collation (ch after h) and has
  // the few and many categories.
  it.each(['de-DE', 'cs-CZ'])(
    'judges the same when started under another default locale: %s',
    async (locale) => {
      const run = await probeLive(engine, locale);
      // Not vacuous: the engine did run under the other default.
      expect(run.raw.defaultLocale).toBe(locale);
      expect(await againstCommitted(engine, run, `under ${locale}`)).toEqual([]);
    },
    ENGINE_TIMEOUT_MS,
  );
});

describe('webkit, build identity', () => {
  it(
    'is still the build its committed verdicts were probed on',
    async () => {
      requireEngines();
      const recorded = committed('webkit').build;
      const live = await playwrightBuild(ENGINES_DIR, 'webkit');
      expect(
        live,
        `Playwright's WebKit is ${live}, but registry/probe/webkit.json was probed on ${recorded}. Re-probe it ${WEBKIT_REPROBE}`,
      ).toBe(recorded);
    },
    ENGINE_TIMEOUT_MS,
  );
});

describe('workerd, formatting live', () => {
  it(
    "formats ny's and iu's dates with their format_locale, never their own data",
    async () => {
      requireEngines();
      // The package's own formatDate, bundled into the worker: resolution runs inside workerd.
      const bundled = await build({
        stdin: {
          contents:
            "import { formatDate, getDateTimeFormat, toLocaleTag } from './src/shared/index.ts';\n" +
            'const instant = Date.UTC(2026, 0, 15);\n' +
            "const options = { dateStyle: 'long', timeZone: 'UTC' };\n" +
            'const row = (code) => ({\n' +
            '  printed: formatDate(instant, toLocaleTag(code), options),\n' +
            '  locale: getDateTimeFormat(toLocaleTag(code), options).resolvedOptions().locale,\n' +
            '});\n' +
            'export default { async fetch() { return new Response(JSON.stringify({\n' +
            "  ny: row('ny'), iu: row('iu'), en: new Intl.DateTimeFormat('en', options).format(instant),\n" +
            '})); } };\n',
          resolveDir: packageRoot,
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        write: false,
        logLevel: 'silent',
      });
      const body = await fetchFromWorkerd(WORKERD, workerdCompatibilityDate(), bundled.outputFiles[0]?.text ?? '');
      interface Row { printed: string; locale: string }
      const live = JSON.parse(body) as { ny: Row; iu: Row; en: string };
      expect(live.en).toBe('January 15, 2026');
      // workerd has no ny or iu locale and falls back to its default, en-US, which prints the same string; so
      // the formatter the package builds is what tells the proxy from that fallback: it must resolve to en.
      for (const code of ['ny', 'iu'] as const) {
        expect(live[code], `${code} in workerd`).toEqual({ printed: live.en, locale: 'en' });
        expect(live[code].printed).not.toMatch(/M\d\d/);
      }
    },
    ENGINE_TIMEOUT_MS,
  );

  // The runtime's side of decisions.md PD-139, inside the engine: workerd does not claim ny for collation, so
  // under a Czech default its own collator sorts ch after h; the package's comparator sorts in root order.
  it(
    'sorts ny in root order with createComparator when workerd starts under a Czech default locale',
    async () => {
      requireEngines();
      const bundled = await build({
        stdin: {
          contents:
            "import { createComparator, getCollator, toLocaleTag } from './src/shared/index.ts';\n" +
            "const words = ['iwe', 'hatchi', 'chakudya', 'dzina', 'cz'];\n" +
            "const ny = toLocaleTag('ny');\n" +
            'export default { async fetch() { return new Response(JSON.stringify({\n' +
            '  defaultLocale: new Intl.DateTimeFormat().resolvedOptions().locale,\n' +
            "  claimed: Intl.Collator.supportedLocalesOf(['ny'], { localeMatcher: 'lookup' }).length > 0,\n" +
            "  native: [...words].sort(new Intl.Collator('ny').compare),\n" +
            '  sorted: [...words].sort(createComparator(ny)),\n' +
            '  collator: getCollator(ny).resolvedOptions().locale,\n' +
            '})); } };\n',
          resolveDir: packageRoot,
          loader: 'ts',
        },
        bundle: true,
        format: 'esm',
        platform: 'neutral',
        write: false,
        logLevel: 'silent',
      });
      const body = await fetchFromWorkerd(WORKERD, workerdCompatibilityDate(), bundled.outputFiles[0]?.text ?? '', 'cs_CZ.UTF-8');
      expect(JSON.parse(body)).toEqual({
        defaultLocale: 'cs-CZ',
        claimed: false,
        // Not vacuous: the engine's own collator for ny is Czech here.
        native: ['cz', 'dzina', 'hatchi', 'chakudya', 'iwe'],
        sorted: ['chakudya', 'cz', 'dzina', 'hatchi', 'iwe'],
        collator: 'en',
      });
    },
    ENGINE_TIMEOUT_MS,
  );
});
