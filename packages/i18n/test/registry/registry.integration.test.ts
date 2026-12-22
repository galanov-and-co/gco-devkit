/**
 * The registry against what it was built from.
 *
 * - The generated modules are what `registry/languages.yaml` generates (the drift test `registry:check` runs).
 * - `capabilities` equals the committed probe verdicts, both ways, and Node, probed now, still prints what its
 *   column says, under this default locale and under two others; `hostDefault` is exactly a set the committed
 *   claims lack; the builds are the ones `probed` names.
 * - `cldr` and `plurals` equal what CLDR itself says, both ways.
 * - Every data set of every language resolves in every engine one of three ways: the engine ships the data; the
 *   app loads it; or a `format_locale` where CLDR has none, whose own data the engine ships. A language CLDR
 *   lacks a set for with no `format_locale`, or a proxy without the data, is refused. A gap in a runtime CI runs
 *   is refused; one in Hermes is reported, since Hermes is re-probed at release and in products.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { cldrFlags, pluralsOf } from '../../scripts/probe/cldr.ts';
import { SECOND_DEFAULT, runNode, runNodeUnder } from '../../scripts/probe/engines.ts';
import { USABLE, buildInputs } from '../../scripts/probe/judge.ts';
import type { Verdict } from '../../scripts/probe/judge.ts';
import { hasFormatJsData } from '../../scripts/registry/format-resolve.ts';
import { readRegistrySource } from '../../scripts/registry/source.ts';
import { DATA_MODULE, FORMAT_MODULE, REGISTRY_YAML, browserAllowlist, generate, readCldrCores } from '../../scripts/registry-build.ts';
import { CLDR_SNAPSHOT, committedResult, openCldr, pinnedFormatjs, PROBE_DIR, registryCodes, toResult, writeProbe } from '../../scripts/registry-probe.ts';
import type { CommittedProbe } from '../../scripts/registry-probe.ts';
import { resolveFormatLocale } from '../../src/registry/format-locale.js';
import { BROWSER_ALLOWLIST, LANGUAGES, PROBED, PSEUDO_LOCALES, getLanguage } from '../../src/registry/languages.js';
import { CAPABILITY_SETS, DATA_SETS, ENGINES } from '../../src/registry/sets.js';
import type { DataSet, Engine } from '../../src/registry/sets.js';
import { formatDate } from '../../src/shared/format/date.js';
import { toLocaleTag } from '../../src/shared/locale.js';
import { TIER1_GAPS } from '../format-data/cases.ts';
import { WALK_TIMEOUT_MS } from '../timeouts.ts';
import { PLURAL_EXCEPTION_REFUSALS, pluralRefusal } from './plural-exceptions.ts';
import { CI_ENGINES, appLoads, pluralLocaleIn, resolve, resolveIn } from './resolve.ts';

const yamlText = readFileSync(REGISTRY_YAML, 'utf8');
const cldr = openCldr(CLDR_SNAPSHOT);
const committed = new Map(
  ENGINES.map((engine) => [
    engine,
    JSON.parse(readFileSync(path.join(PROBE_DIR, `${engine}.json`), 'utf8')) as CommittedProbe,
  ]),
);

/** The 25 languages CLDR 48 has no locale for. */
const NO_LOCALE = [
  'ace', 'azb', 'bcl', 'bi', 'bjn', 'crh-Latn', 'crs', 'fj', 'fon', 'hmn', 'iba', 'ilo', 'kbd', 'lus',
  'mad', 'mh', 'mhr', 'min', 'new', 'sm', 'srn', 'tcy', 'tet', 'tum', 'udm',
];
/**
 * The 10 whose CLDR 48 month names are root's `M01` placeholders, and `mni-Mtei`: CLDR's `mni` is Bengali-script
 * with real month names, but CLDR 48's `mni-Mtei` has `M01`–`M12` in all four contexts.
 */
const ROOT_MONTHS = ['ny', 'ss', 've', 'dv', 'iu', 'kaa-Latn', 'ltg', 'myv', 'nr', 'skr', 'mni-Mtei'];

/** Probing every registry language takes about 1 s here and 10 s on a loaded CI runner. */
const PROBE_TIMEOUT_MS = 60_000;

/**
 * The ICU and CLDR a Node build string names: `node v26.14.0 (ICU 78.3, CLDR 48.0)` gives `ICU 78.3, CLDR 48.0`. A Node
 * release on the same data needs no re-probe: the live verdicts are compared with the committed ones either way.
 */
function localeData(build: string | undefined): string {
  const data = /^node v[\d.]+ \((ICU [\d.]+, CLDR [\d.]+)\)$/.exec(build ?? '')?.[1];
  if (data === undefined) throw new Error(`not a Node build string: ${String(build)}`);
  return data;
}

describe('the generated modules', () => {
  it('are what registry/languages.yaml generates (registry:check)', () => {
    const modules = generate(yamlText, readCldrCores());
    for (const file of [DATA_MODULE, FORMAT_MODULE]) {
      expect(readFileSync(file, 'utf8'), `${path.basename(file)} is stale: run pnpm -C packages/i18n registry:build`).toBe(
        modules.get(file),
      );
    }
  }, PROBE_TIMEOUT_MS);

  it('carry the browser allowlist generated from the probe rows, Tier 0 only', () => {
    expect(BROWSER_ALLOWLIST).toEqual(browserAllowlist(readRegistrySource(yamlText)));
    expect(Object.keys(BROWSER_ALLOWLIST)).toEqual(LANGUAGES.filter((l) => l.tier === 0).map((l) => l.code));
  }, PROBE_TIMEOUT_MS);

  it('carry accepted GlotLID labels: the seed alone by default, the drill-measured set where listed', () => {
    expect(getLanguage('fr')?.glotlidAccepted).toEqual(['fra_Latn']);
    expect(getLanguage('kmr')?.glotlidAccepted).toEqual(['kmr_Latn', 'kiu_Latn']);
    expect(Object.isFrozen(getLanguage('kmr')?.glotlidAccepted)).toBe(true);
    expect(LANGUAGES.every((l) => l.glotlidAccepted.length > 0)).toBe(true);
  });

  it('name each language in list form: its first letter upper-case where that letter has case', () => {
    // Georgian is unicameral in running text: Unicode pairs its letters with Mtavruli, which no name is written in.
    const UNICAMERAL = ['ka'];
    // These Bantu names carry a lower-case class prefix before the capital: isiZulu, chiShona.
    const CLASS_PREFIX = ['zu', 'sn', 'ss', 'xh', 'nr'];
    // A letter of a caseless script equals both of its case mappings, so it is never read as lower-case.
    const lowerCase = (letter: string | undefined): boolean => {
      if (letter === undefined) return false;
      return letter === letter.toLowerCase() && letter !== letter.toUpperCase();
    };
    // A modifier letter has no case and is passed over: haw's name opens with the ʻokina, U+02BB.
    const firstLetter = (name: string): string | undefined => [...name].find((character) => /[\p{Lu}\p{Ll}\p{Lt}\p{Lo}]/u.test(character));
    const sentenceForm = LANGUAGES.filter((l) => lowerCase(firstLetter(l.nativeName))).map((l) => l.code);
    expect(sentenceForm.sort()).toEqual([...UNICAMERAL, ...CLASS_PREFIX].sort());
  });

  it('never list a pseudo-locale among the languages', () => {
    const codes = new Set(LANGUAGES.map((language) => language.code));
    expect(PSEUDO_LOCALES.map((pseudo) => pseudo.code)).toEqual(['en-XA', 'ar-XB']);
    for (const pseudo of PSEUDO_LOCALES) expect(codes.has(pseudo.code)).toBe(false);
  });
});

describe('capabilities', () => {
  it.each(ENGINES)('equal the committed %s verdicts, both ways', (engine) => {
    const probe = committed.get(engine);
    expect(probe?.sets).toEqual(CAPABILITY_SETS);
    expect(Object.keys(probe?.verdicts ?? {}).sort()).toEqual(LANGUAGES.map((l) => l.code).sort());
    const mismatches: string[] = [];
    for (const language of LANGUAGES) {
      CAPABILITY_SETS.forEach((set, i) => {
        const verdict = probe?.verdicts[language.code]?.[i];
        const usable = verdict !== undefined && USABLE.has(verdict);
        if (language.capabilities[engine][set] !== usable) {
          mismatches.push(`${language.code}.capabilities.${engine}.${set}: registry ${String(!usable)}, probe ${String(verdict)}`);
        }
      });
    }
    expect(mismatches).toEqual([]);
  });

  it.each(ENGINES)('judge %s hostDefault exactly where it does not claim the set or the set moved with the default, never usable', (engine) => {
    const probe = committed.get(engine);
    expect(probe?.defaultLocale).toMatch(/^[a-z]{2,3}(-[A-Za-z0-9]+)*$/);
    expect(Object.keys(probe?.claimed ?? {}).sort()).toEqual(LANGUAGES.map((l) => l.code).sort());
    const wrong: string[] = [];
    let hostDefault = 0;
    for (const language of LANGUAGES) {
      const claims = probe?.claimed[language.code];
      const moved = probe?.moved[language.code] ?? [];
      // A set is recorded as moving only where the engine claims it.
      for (const set of moved) {
        if (claims?.[CAPABILITY_SETS.indexOf(set)] !== true) wrong.push(`${language.code}.${set}: recorded as moving, yet not claimed`);
      }
      CAPABILITY_SETS.forEach((set, i) => {
        const verdict = probe?.verdicts[language.code]?.[i];
        if (verdict === 'hostDefault') hostDefault++;
        const expected = (verdict === 'hostDefault') === (claims?.[i] === false || moved.includes(set));
        if (!expected) wrong.push(`${language.code}.${set}: verdict ${String(verdict)}, claimed ${JSON.stringify(claims?.[i] ?? null)}`);
        if (verdict === 'hostDefault' && language.capabilities[engine][set]) wrong.push(`${language.code}.${set}: hostDefault yet capability true`);
      });
    }
    expect(wrong).toEqual([]);
    // Not vacuous: every engine lacks some language.
    expect(hostDefault).toBeGreaterThan(100);
    // Every row has its claims on record.
    expect(LANGUAGES.filter((l) => !Array.isArray(probe?.claimed[l.code])).map((l) => l.code)).toEqual([]);
    // Every engine ran twice, the second time under another default locale.
    expect(probe?.secondDefaultLocale?.startsWith('ar')).toBe(true);
    expect(probe?.secondDefaultLocale).not.toBe(probe?.defaultLocale);
  });

  it("record the sets that moved with the default locale: ak and seven more in workerd and Chromium, Android Hermes's own collator for mni-Mtei, none elsewhere", () => {
    const MOVED = { az: ['number', 'date'], kk: ['number', 'date'], pa: ['number', 'date'], uz: ['number', 'date'], ak: ['number', 'date'], bs: ['number', 'date'], sd: ['number', 'date'], kok: ['number', 'date'] };
    for (const engine of ENGINES) {
      const moved = engine === 'workerd' || engine === 'chromium' ? MOVED : engine === 'hermes-android' ? { 'mni-Mtei': ['collator'] } : {};
      expect(committed.get(engine)?.moved, engine).toEqual(moved);
    }
  });

  it('name the builds they were measured on', () => {
    expect(PROBED.map((row) => [row.engine, row.build, row.measured])).toEqual(
      ENGINES.map((engine) => [engine, committed.get(engine)?.build, committed.get(engine)?.measuredAt]),
    );
  });

  it('are what `write` gives when no engine was re-probed: each keeps its committed record', () => {
    const results = new Map(ENGINES.map((engine) => [engine, committedResult(engine)]));
    expect(writeProbe(yamlText, cldr, results)).toBe(yamlText);
  });

  it("match what this Node prints now (the node column, re-probed live)", async () => {
    const node = committed.get('node');
    const { codes, scripts } = registryCodes(yamlText);
    const { inputs } = buildInputs(codes, scripts, cldr);
    const run = runNode(codes, inputs);
    expect(localeData(run.build), 'the node column was probed on other locale data: re-run registry:probe').toBe(localeData(node?.build));
    const second = runNodeUnder(SECOND_DEFAULT.lcAll, codes, inputs);
    expect(second.raw.defaultLocale).toBe(node?.secondDefaultLocale);
    const formatjs = await pinnedFormatjs(codes, inputs, { cldr });
    const live = toResult('node', run, { codes, cldr, reference: run.raw, wallMs: 0, second: second.raw, formatjs });
    expect(live.moved).toEqual(node?.moved);
    const moved: string[] = [];
    for (const code of codes) {
      CAPABILITY_SETS.forEach((set, i) => {
        if (live.verdicts[code]?.[set] !== node?.verdicts[code]?.[i]) {
          moved.push(`${code}.${set}: committed ${String(node?.verdicts[code]?.[i])}, now ${String(live.verdicts[code]?.[set])}`);
        }
      });
    }
    expect(moved).toEqual([]);
  }, PROBE_TIMEOUT_MS);

  // The control of portfolio/rules/i18n.md §4: a verdict that follows the host's locale is not a capability. ICU
  // reads LC_ALL once at startup, so the probe runs again as a process of its own, which judges itself against a
  // run under SECOND_DEFAULT as the committed column was.
  it.each([
    ['de_DE.UTF-8', 'de-DE'],
    ['cs_CZ.UTF-8', 'cs-CZ'],
  ])('move no verdict when this Node runs under another default locale: LC_ALL=%s', (lcAll, defaultLocale) => {
    const node = committed.get('node');
    const child = fileURLToPath(new URL('./node-probe-child.ts', import.meta.url));
    const out = execFileSync(process.execPath, [child], {
      env: { ...process.env, LC_ALL: lcAll, LANG: lcAll },
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const live = JSON.parse(out) as {
      defaultLocale: string;
      secondDefaultLocale: string;
      build: string;
      verdicts: Record<string, Record<string, Verdict>>;
      moved: Record<string, string[]>;
    };
    // Not vacuous: the child did run under the other default, and its second run under the committed one.
    expect(live.defaultLocale).toBe(defaultLocale);
    expect(live.secondDefaultLocale).toBe(node?.secondDefaultLocale);
    expect(live.moved).toEqual(node?.moved);
    expect(localeData(live.build)).toBe(localeData(node?.build));
    const moved: string[] = [];
    for (const language of LANGUAGES) {
      CAPABILITY_SETS.forEach((set, i) => {
        const now = live.verdicts[language.code]?.[set];
        if (now !== node?.verdicts[language.code]?.[i]) {
          moved.push(`${language.code}.${set}: committed ${String(node?.verdicts[language.code]?.[i])}, under ${defaultLocale} ${String(now)}`);
        }
      });
    }
    expect(moved).toEqual([]);
  }, PROBE_TIMEOUT_MS);
});

describe('cldr and plurals', () => {
  it('equal what CLDR 48 says, both ways', () => {
    const mismatches: string[] = [];
    for (const language of LANGUAGES) {
      const flags = cldrFlags(cldr, language.code);
      for (const set of DATA_SETS) {
        if (language.cldr[set] !== flags[set]) {
          mismatches.push(`${language.code}.cldr.${set}: registry ${String(language.cldr[set])}, CLDR ${String(flags[set])}`);
        }
      }
      const plurals = pluralsOf(cldr, language.code);
      if (language.plurals !== plurals) mismatches.push(`${language.code}.plurals: registry ${language.plurals}, CLDR ${plurals}`);
    }
    expect(mismatches).toEqual([]);
  });

  it('mark every set missing for the 25 without a CLDR locale, and nothing else of theirs', () => {
    const allMissing = LANGUAGES.filter((l) => DATA_SETS.every((set) => !l.cldr[set])).map((l) => l.code);
    expect(allMissing.sort()).toEqual([...NO_LOCALE].sort());
  });

  it("mark date missing for exactly the 25 and the 10 with root's month names, plus mni-Mtei", () => {
    const dateMissing = LANGUAGES.filter((l) => !l.cldr.date).map((l) => l.code);
    expect(dateMissing.sort()).toEqual([...NO_LOCALE, ...ROOT_MONTHS].sort());
    const otherSetMissing = LANGUAGES.filter(
      (l) => !NO_LOCALE.includes(l.code) && DATA_SETS.some((set) => set !== 'date' && !l.cldr[set]),
    );
    expect(otherSetMissing.map((l) => l.code)).toEqual([]);
  });

  it('give plurals: other to the 25 and the 21 with no CLDR plural rules, 46 in all', () => {
    const other = LANGUAGES.filter((l) => l.plurals === 'other').map((l) => l.code);
    expect(other).toHaveLength(46);
    for (const code of NO_LOCALE) expect(other).toContain(code);
  });
});

/** Refused by the walk and pinned: the plural exceptions of `plural-exceptions.ts`. */
const ACCEPTED = PLURAL_EXCEPTION_REFUSALS;

/** Every set of every language in every CI runtime: the refusals, and how many resolve each way per runtime. */
function resolveAll(loads = appLoads): { refusals: string[]; counts: Map<Engine, Record<string, number>> } {
  const refusals: string[] = [];
  const counts = new Map<Engine, Record<string, number>>(CI_ENGINES.map((engine) => [engine, {}]));
  for (const language of LANGUAGES) {
    for (const set of DATA_SETS) {
      for (const engine of CI_ENGINES) {
        try {
          const way = resolveIn(language.code, set, engine, loads);
          const tally = counts.get(engine)!;
          tally[way] = (tally[way] ?? 0) + 1;
        } catch (error) {
          refusals.push((error as Error).message);
        }
      }
      const own = language.cldr[set] && (set === 'plural' || hasFormatJsData(language.code, set));
      if (own && resolveFormatLocale(language.code, set) !== language.code) {
        refusals.push(`${language.code}.${set}: CLDR and FormatJS have the data, yet it resolves to ${resolveFormatLocale(language.code, set)}`);
      }
    }
  }
  return { refusals: [...new Set(refusals)], counts };
}

describe('format resolution in every engine', () => {
  it('resolves every set of every language in every CI runtime: ships, loads, or a proxy that resolves there', () => {
    const { refusals, counts } = resolveAll();
    expect([...refusals].sort()).toEqual([...ACCEPTED].sort());
    console.info(`resolutions per CI runtime:\n${[...counts].map(([e, c]) => `  ${e}: ${JSON.stringify(c)}`).join('\n')}`);
    // Reported, not refused: Hermes is re-probed at release and in products.
    const hermes = LANGUAGES.flatMap((l) => DATA_SETS.flatMap((set) => (resolve(l.code, set, 'hermes-ios').endsWith('gap') ? [`${l.code}.${set}`] : [])));
    console.info(`hermes-ios gaps, loaded by the ./react-native entry and the scaffold's locale data: ${hermes.join(' ')}`);
    // resolveAll walks every language, set and CI runtime: 5.4 s on a CI runner, past the 5 s default.
  }, WALK_TIMEOUT_MS);

  it.each(['workerd', 'chromium'] as const)(
    "loads the Tier 1 gaps in %s by name: the 22's number, date, relative time and list",
    (engine) => {
      expect(TIER1_GAPS).toHaveLength(22);
      for (const set of ['number', 'date', 'relativeTime', 'list'] as const) {
        expect(TIER1_GAPS.map((code) => `${code}.${set}: ${resolveIn(code, set, engine)}`)).toEqual(TIER1_GAPS.map((code) => `${code}.${set}: loads`));
      }
    },
  );

  it('control: one entry’s coverage removed is refused, naming runtime, language and set', () => {
    const loads = (code: string, set: DataSet, engine: Engine) => !(code === 'hy' && set === 'number' && engine === 'workerd') && appLoads(code, set, engine);
    expect(resolveAll(loads).refusals.sort()).toEqual(['workerd: hy.number: the engine lacks it and the app loads nothing for it', ...ACCEPTED].sort());
  }, WALK_TIMEOUT_MS);

  it('control: a plural pair the engine does not claim is refused without a plural locale usable there, naming runtime and language', () => {
    expect(resolve('ny', 'plural', 'gecko')).toBe('own gap');
    expect(resolveIn('ny', 'plural', 'gecko')).toBe('plural locale');
    // No plural locale named for it.
    const none = (code: string, engine: Engine) => pluralLocaleIn(code, engine, {});
    expect(() => resolveIn('ny', 'plural', 'gecko', appLoads, none)).toThrow(pluralRefusal('gecko', 'ny'));
    // One named whose rules Firefox does not ship either: pap.
    expect(getLanguage('pap')?.capabilities.gecko.plural).toBe(false);
    const unusable = (code: string, engine: Engine) => pluralLocaleIn(code, engine, { ny: 'pap' });
    expect(() => resolveIn('ny', 'plural', 'gecko', appLoads, unusable)).toThrow('gecko: ny.plural: the engine does not claim it and the registry names no plural locale for it');
  });

  it('control: a format_locale that is a gap where nothing loads it is refused, naming runtime, language, proxy and set', () => {
    // `new`'s date resolves to `ne`, itself a gap in workerd; here nothing loads it there.
    const loads = (code: string, set: DataSet, engine: Engine) => !(code === 'new' && set === 'date' && engine === 'workerd') && appLoads(code, set, engine);
    expect(resolve('new', 'date', 'workerd')).toBe('proxy gap');
    expect(resolveAll(loads).refusals.sort()).toEqual(['workerd: new.date: its format_locale ne lacks date there and nothing loads it', ...ACCEPTED].sort());
  }, WALK_TIMEOUT_MS);

  it.each(['ny', 'iu'])("formats %s's date with its format_locale in Node and workerd, never its own data", (code) => {
    const language = getLanguage(code);
    expect(language?.cldr.date).toBe(false);
    const proxy = language?.formatLocale;
    expect(proxy).toBe('en');
    expect(resolveFormatLocale(code, 'date')).toBe(proxy);
    for (const engine of ['node', 'workerd'] as const) expect(resolve(code, 'date', engine)).toBe('proxy ships');
    const instant = Date.UTC(2026, 0, 15);
    const options = { dateStyle: 'long', timeZone: 'UTC' } as const;
    const printed = formatDate(instant, toLocaleTag(code), options);
    expect(printed).toBe(new Intl.DateTimeFormat(proxy, options).format(instant));
    // CLDR's own data for it is root's month placeholder, which this output must never carry.
    expect(printed).not.toMatch(/M\d\d/);
  });

  it.each([
    ['azb', 'list', 'webkit'],
    ['tcy', 'date', 'webkit'],
    ['kaa-Latn', 'date', 'workerd'],
    ['new', 'relativeTime', 'workerd'],
  ] as const)('counts %s.%s in %s as a proxy gap, not an own gap', (code, set, engine) => {
    expect(getLanguage(code)?.cldr[set]).toBe(false);
    expect(resolve(code, set, engine)).toBe('proxy gap');
  });

  it('proxies a set CLDR has where the pinned FormatJS lacks it, and keeps a carried language on its own tag', () => {
    expect(getLanguage('ny')?.cldr.number).toBe(true);
    expect(resolveFormatLocale('ny', 'number')).toBe('en');
    expect(resolveFormatLocale('ny', 'list')).toBe('en');
    expect(resolveFormatLocale('gn', 'number')).toBe('gn');
    expect(resolveFormatLocale('ace', 'list')).toBe('id');
  });
});
