/**
 * `pnpm -C packages/i18n registry:probe`: measure what each engine prints, and
 * write the registry's `plurals`, `cldr`, `capabilities` and `probed` from it.
 *
 *   node scripts/registry-probe.ts run <engine> --cldr <dir> --out <file> [engine options]
 *     node                                   this Node
 *     workerd        --workerd <bin> --compat <date>
 *     chromium|webkit|gecko  --playwright <node_modules holding playwright>
 *     chrome-android --playwright <node_modules> --cdp <DevTools endpoint>
 *     formatjs       --formatjs <node_modules holding @formatjs/* and esbuild>
 *     fake-english|fake-root                 the negative controls: a fake Intl claiming every language
 *   Every `run` engine but formatjs and the fakes is judged against the package's own pinned FormatJS: its
 *   number, date, relativeTime and list are usable only where they print what that FormatJS prints, so every
 *   runtime prints one CLDR release for them.
 *   node scripts/registry-probe.ts write --cldr <dir> <result.json>...
 *     results of the engines re-probed (node workerd chromium webkit gecko hermes-ios hermes-android); an engine
 *     not given keeps its committed record. Writes the registry fields and each given engine's committed verdicts,
 *     `registry/probe/<engine>.json`
 *   node scripts/registry-probe.ts snapshot --cldr <dir>
 *     writes `registry/probe/cldr.json`, what the judge reads from CLDR for the registry's codes; the tests
 *     judge against it
 *
 * `<dir>` holds cldr-json 48.0.0 (cldr-core, cldr-numbers-full, cldr-dates-full, cldr-misc-full), the CLDR the
 * judging Node's ICU carries; the run refuses any other pairing. Each `run` of node, workerd or a launched
 * browser probes the engine twice, under the host's default locale and under `SECOND_DEFAULT`, and a set whose
 * output differs between the two is `hostDefault`. Hermes results come from an app on a simulator and an emulator
 * (`scripts/probe/hermes-app.ts`), which writes the same result shape from two runs under two device languages;
 * the README's "Re-probing the engines" says what the Hermes columns hold.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { YAMLMap } from 'yaml';
import { parse, parseDocument } from 'yaml';

import { DATE_CALENDARS, FORMAT_PROXIES } from '../src/registry/format.generated.ts';
import { cldrFlags, cldrFromSnapshot, loadCldr, pluralsOf, snapshotCldr } from './probe/cldr.ts';
import type { Cldr, CldrSnapshot } from './probe/cldr.ts';
import { SECOND_DEFAULT, runFake, runFormatjs, runNode, runNodeUnder, runPlaywright, runWorkerd } from './probe/engines.ts';
import type { EngineRun } from './probe/engines.ts';
import { USABLE, buildInputs, judge, verdictCounts } from './probe/judge.ts';
import type { Verdict } from './probe/judge.ts';
import { CAPABILITY_SETS, DATA_SETS, ENGINES } from './registry/source.ts';
import type { CapabilitySet, Engine } from './registry/source.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REGISTRY_YAML = path.join(packageRoot, 'registry', 'languages.yaml');
/** The committed probe record: the CLDR snapshot the verdicts were judged against, and one verdict file per engine. */
export const PROBE_DIR = path.join(packageRoot, 'registry', 'probe');
export const CLDR_SNAPSHOT = path.join(PROBE_DIR, 'cldr.json');

/**
 * The codes whose date set is judged against CLDR alone: those whose date locale, as `resolveFormatLocale(code,
 * 'date')` gives it for a registry code, writes dates in a calendar the pinned FormatJS cannot print
 * (`DATE_CALENDARS`). azb's date locale is fa.
 */
export function calendarDates(codes: readonly string[]): ReadonlySet<string> {
  return new Set(codes.filter((code) => dateLocale(code) in DATE_CALENDARS));
}

/** A registry code's date locale, as `resolveFormatLocale(code, 'date')` gives it: azb's is fa. */
export function dateLocale(code: string): string {
  const [formatLocale, missing] = FORMAT_PROXIES[code] ?? [null, 0];
  return (missing & (1 << DATA_SETS.indexOf('date'))) !== 0 && formatLocale !== null ? formatLocale : code;
}

/**
 * The pinned FormatJS's run of `codes` (`runFormatjs`), CLDR aliases from `cldr`, FormatJS from `dir`: this package's
 * node_modules by default.
 */
export function pinnedFormatjs(
  codes: readonly string[],
  inputs: Parameters<typeof runFormatjs>[2],
  { cldr, dir = path.join(packageRoot, 'node_modules') }: { readonly cldr: Cldr; readonly dir?: string },
): ReturnType<typeof runFormatjs> {
  return runFormatjs(dir, codes, inputs, (code) => cldr.localeName(code) ?? code);
}

export interface ProbeResult {
  readonly engine: string;
  readonly build: string;
  readonly measuredAt: string;
  readonly judgedAgainst: string;
  /** A Hermes record's alone: the FormatJS releases the probed app held, by package. */
  readonly formatjs?: Readonly<Record<string, string>>;
  readonly wallMs: number;
  /** The engine's default locale during the run. */
  readonly defaultLocale: string;
  /** The engine's default locale during its second run; `null` where the engine was run once. */
  readonly secondDefaultLocale: string | null;
  /** Per code, the sets the engine claims whose output differed between the two runs; a code with none is absent. */
  readonly moved: Record<string, CapabilitySet[]>;
  readonly counts: Record<CapabilitySet, Record<Verdict, number>>;
  /** Per code, per set: the verdict. */
  readonly verdicts: Record<string, Record<CapabilitySet, Verdict>>;
  /**
   * Per code, per set: whether the engine claims the language for that API; `hostDefault` is exactly a set it
   * does not claim or one listed in `moved`.
   */
  readonly claimed: Record<string, Record<CapabilitySet, boolean>>;
  /** Per code, per set, for a verdict other than `own`: what the engine printed. */
  readonly details: Record<string, Partial<Record<CapabilitySet, unknown>>>;
  readonly extra?: unknown;
}

/** Registry codes and scripts, read without validating the fields this script is about to write. */
export function registryCodes(yamlText: string): { codes: string[]; scripts: Record<string, string> } {
  const document = parse(yamlText) as { languages: { code: string; script: string }[] };
  const codes = document.languages.map((l) => l.code);
  const scripts = Object.fromEntries(document.languages.map((l) => [l.code, l.script]));
  return { codes, scripts };
}

/** The CLDR to judge against: unpacked cldr-json (a directory) or the committed snapshot (a `.json` file). */
export function openCldr(source: string): Cldr {
  const cldr = source.endsWith('.json')
    ? cldrFromSnapshot(JSON.parse(readFileSync(source, 'utf8')) as CldrSnapshot)
    : loadCldr(source);
  // The collator reference is Node's own full ICU, so it must carry the CLDR the judging data comes from.
  if (`${process.versions['cldr']}.0` !== cldr.version && process.versions['cldr'] !== cldr.version) {
    throw new Error(`Node carries CLDR ${process.versions['cldr']}, the judging data at ${source} is CLDR ${cldr.version}`);
  }
  return cldr;
}

/** What a run is judged by, and what its result records beside the verdicts. */
export interface Judging {
  readonly codes: readonly string[];
  readonly cldr: Cldr;
  /** Node's run of the same codes: the collator reference. */
  readonly reference: EngineRun['raw'];
  readonly wallMs: number;
  readonly extra?: unknown;
  /** The same engine's run under a second default locale. */
  readonly second?: EngineRun['raw'] | undefined;
  /** When the run ended, where that is not now. */
  readonly measuredAt?: string;
  /** The pinned FormatJS's run of the same codes (`runFormatjs`), which a native engine's format-data sets are held to. */
  readonly formatjs?: { readonly build: string; readonly raw: EngineRun['raw'] } | undefined;
}

/** Judge one engine run into the result shape `write` reads. */
export function toResult(engine: string, run: EngineRun, judging: Judging): ProbeResult {
  const { codes, cldr, reference, wallMs, extra, second, formatjs, measuredAt = new Date().toISOString() } = judging;
  if (run.raw.registryCodes !== codes.length || Object.keys(run.raw.languages).length !== codes.length) {
    throw new Error(`${engine} returned ${Object.keys(run.raw.languages).length} of ${codes.length} languages`);
  }
  const judged = judge(run.raw, codes, { cldr, reference, second, formatjs: formatjs?.raw, calendarDates: calendarDates(codes) });
  const moved: ProbeResult['moved'] = {};
  const verdicts: ProbeResult['verdicts'] = {};
  const details: ProbeResult['details'] = {};
  const claimed: ProbeResult['claimed'] = {};
  for (const code of codes) {
    const row = judged[code];
    const raw = run.raw.languages[code];
    if (row === undefined || raw === undefined) throw new Error(`no verdicts for ${code}`);
    verdicts[code] = {} as Record<CapabilitySet, Verdict>;
    details[code] = {};
    const claims = {} as Record<CapabilitySet, boolean>;
    claimed[code] = claims;
    for (const set of CAPABILITY_SETS) {
      verdicts[code][set] = row[set].verdict;
      claims[set] = raw[set].claimed;
      if (raw[set].claimed && second !== undefined && raw[set].host !== second.languages[code]?.[set].host) {
        (moved[code] ??= []).push(set);
      }
      if (row[set].verdict !== 'own') details[code][set] = row[set].detail;
    }
  }
  return {
    engine,
    build: run.build,
    measuredAt,
    judgedAgainst:
      `CLDR ${cldr.version} (cldr-json)${formatjs === undefined ? '' : `, format-data sets also against ${formatjs.build}`}; ` +
      `collator reference node ${process.version} ICU ${process.versions['icu']}`,
    wallMs: Math.round(wallMs),
    defaultLocale: run.raw.defaultLocale,
    secondDefaultLocale: second?.defaultLocale ?? null,
    moved,
    counts: verdictCounts(judged),
    verdicts,
    claimed,
    details,
    ...(extra === undefined ? {} : { extra }),
  };
}

/**
 * The committed form of a result: verdicts and claims in {@link CAPABILITY_SETS} order, without the printed
 * details. `claimed` and `moved` are what the `hostDefault` verdict is derived from, under the two default locales
 * named.
 */
export interface CommittedProbe {
  readonly engine: string;
  readonly build: string;
  readonly measuredAt: string;
  readonly judgedAgainst: string;
  readonly formatjs?: Readonly<Record<string, string>>;
  readonly wallMs: number;
  readonly defaultLocale: string;
  readonly secondDefaultLocale: string | null;
  readonly sets: readonly CapabilitySet[];
  readonly verdicts: Record<string, readonly Verdict[]>;
  readonly claimed: Record<string, readonly boolean[]>;
  readonly moved: Record<string, readonly CapabilitySet[]>;
}

/** One line per code, so a re-probe's diff names the languages that moved. */
export function serializeCommittedProbe(result: ProbeResult): string {
  const head = {
    engine: result.engine,
    build: result.build,
    measuredAt: result.measuredAt,
    judgedAgainst: result.judgedAgainst,
    ...(result.formatjs === undefined ? {} : { formatjs: result.formatjs }),
    wallMs: result.wallMs,
    defaultLocale: result.defaultLocale,
    secondDefaultLocale: result.secondDefaultLocale,
    sets: CAPABILITY_SETS,
  };
  const lines = <T>(rows: Record<string, Record<CapabilitySet, T>>): string =>
    Object.entries(rows)
      .map(([code, row]) => `    ${JSON.stringify(code)}: ${JSON.stringify(CAPABILITY_SETS.map((set) => row[set]))}`)
      .join(',\n');
  const top = JSON.stringify(head, null, 2).replace(/\n}$/, ',\n  "verdicts": {\n');
  const moved = Object.entries(result.moved)
    .map(([code, sets]) => `    ${JSON.stringify(code)}: ${JSON.stringify(sets)}`)
    .join(',\n');
  return `${top}${lines(result.verdicts)}\n  },\n  "claimed": {\n${lines(result.claimed)}\n  },\n  "moved": {${moved === '' ? '' : `\n${moved}\n  `}}\n}\n`;
}

/** What {@link writeProbe} reads of an engine's result. */
type WrittenResult = Pick<ProbeResult, 'build' | 'measuredAt' | 'verdicts'>;

/** The committed record of an engine that was not re-probed, its verdict rows keyed by set again. */
export function committedResult(engine: Engine): WrittenResult {
  const { build, measuredAt, sets, verdicts } = JSON.parse(
    readFileSync(path.join(PROBE_DIR, `${engine}.json`), 'utf8'),
  ) as CommittedProbe;
  const keyed = (row: readonly Verdict[]) =>
    Object.fromEntries(sets.map((set, i) => [set, row[i]])) as Record<CapabilitySet, Verdict>;
  return {
    build,
    measuredAt,
    verdicts: Object.fromEntries(Object.entries(verdicts).map(([code, row]) => [code, keyed(row)])),
  };
}

function option(args: string[], name: string): string {
  const i = args.indexOf(`--${name}`);
  const value = i >= 0 ? args[i + 1] : undefined;
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
}

async function run(args: string[]): Promise<void> {
  const engine = args[0] ?? '';
  const cldr = openCldr(option(args, 'cldr'));
  const out = option(args, 'out');
  const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
  const { inputs } = buildInputs(codes, scripts, cldr);
  const reference = runNode(codes, inputs).raw;
  // Every engine but FormatJS itself and the fakes has its format-data sets held to the pinned FormatJS, so every
  // runtime prints one CLDR release for them.
  const formatjs =
    engine === 'formatjs' || engine.startsWith('fake-') ? undefined : await pinnedFormatjs(codes, inputs, { cldr });
  const started = performance.now();
  let result: EngineRun;
  let second: EngineRun | undefined;
  let extra: unknown;
  switch (engine) {
    case 'node':
      result = runNode(codes, inputs);
      second = runNodeUnder(SECOND_DEFAULT.lcAll, codes, inputs);
      break;
    case 'workerd':
      result = await runWorkerd(option(args, 'workerd'), option(args, 'compat'), codes, inputs);
      second = await runWorkerd(option(args, 'workerd'), option(args, 'compat'), codes, inputs, SECOND_DEFAULT.lcAll);
      break;
    case 'chromium':
    case 'webkit':
    case 'gecko': {
      const target = engine === 'gecko' ? 'firefox' : engine;
      const r = await runPlaywright(option(args, 'playwright'), target, codes, inputs);
      result = r;
      second = await runPlaywright(option(args, 'playwright'), target, codes, inputs, SECOND_DEFAULT.locale);
      extra = { userAgent: r.userAgent };
      break;
    }
    case 'chrome-android': {
      const r = await runPlaywright(option(args, 'playwright'), { cdp: option(args, 'cdp') }, codes, inputs);
      result = r;
      extra = { userAgent: r.userAgent };
      break;
    }
    case 'formatjs': {
      const r = await pinnedFormatjs(codes, inputs, { cldr, dir: option(args, 'formatjs') });
      result = r;
      extra = { files: r.files, loadErrors: r.loadErrors };
      break;
    }
    case 'fake-english':
    case 'fake-root':
      result = runFake(engine === 'fake-english' ? 'english' : 'root', codes, inputs);
      break;
    default:
      throw new Error(`unknown engine "${engine}"`);
  }
  const wall = performance.now() - started;
  if (second !== undefined && second.build !== result.build) throw new Error(`the second run was ${second.build}, the first ${result.build}`);
  const probe = toResult(engine, result, { codes, cldr, reference, wallMs: wall, extra, second: second?.raw, formatjs });
  writeFileSync(out, `${JSON.stringify(probe)}\n`);
  process.stdout.write(`${engine}: ${probe.build}; ${probe.wallMs} ms; written ${out}\n`);
}

/**
 * Write `plurals`, `cldr` (from CLDR alone), `capabilities.<engine>` (usable = own or cldrRoot; from each
 * engine's result) and the `probed` builds into the registry source, in place. Comments and every other field are
 * kept.
 */
export function writeProbe(yamlText: string, cldr: Cldr, results: ReadonlyMap<Engine, WrittenResult>): string {
  for (const engine of ENGINES) if (!results.has(engine)) throw new Error(`no result for engine ${engine}`);
  const document = parseDocument(yamlText);
  const languages = document.get('languages') as { items: YAMLMap[] };
  for (const item of languages.items) {
    const code = item.get('code') as string;
    const flow = (value: Record<string, boolean>): YAMLMap => {
      const node = document.createNode(value) as YAMLMap;
      node.flow = true;
      return node;
    };
    const capabilities = document.createNode({}) as YAMLMap;
    for (const engine of ENGINES) {
      const verdicts = results.get(engine)?.verdicts[code];
      if (verdicts === undefined) throw new Error(`${engine} has no verdicts for ${code}`);
      const flags = Object.fromEntries(CAPABILITY_SETS.map((set) => [set, USABLE.has(verdicts[set])]));
      capabilities.set(engine, flow(flags));
    }
    const cldrRow = cldrFlags(cldr, code);
    const values: [string, unknown][] = [
      ['plurals', pluralsOf(cldr, code)],
      ['format_locale', item.get('format_locale')],
      ['cldr', flow(Object.fromEntries(DATA_SETS.map((set) => [set, cldrRow[set]])))],
      ['capabilities', capabilities],
    ];
    for (const [key] of values) item.delete(key);
    const at = item.items.findIndex((pair) => (pair.key as { value?: unknown }).value === 'direction') + 1;
    const pairs = values.filter(([, value]) => value !== undefined).map(([key, value]) => document.createPair(key, value));
    item.items.splice(at, 0, ...pairs);
  }
  const probed = ENGINES.map((engine) => {
    const result = results.get(engine)!;
    return { engine, build: result.build, measured: result.measuredAt };
  });
  document.set('probed', document.createNode(probed));
  return unpadFlowSequences(document.toString({ lineWidth: 0 }));
}

/**
 * The `yaml` package pads every flow collection (`[ a, b ]`, `{ a: b }`) or none. Prettier, which formats the
 * registry source, pads a flow mapping and not a flow sequence, so a sequence that is a line's whole value is
 * written here without the padding and a write leaves the file as Prettier keeps it.
 */
export function unpadFlowSequences(yamlText: string): string {
  return yamlText.replace(/^(\s*(?:- )?[\w-]+: )\[ (.*) \]$/gm, '$1[$2]');
}

function write(args: string[]): Promise<void> {
  const cldr = openCldr(option(args, 'cldr'));
  const files = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--cldr');
  const results = new Map<Engine, ProbeResult>();
  for (const file of files) {
    const result = JSON.parse(readFileSync(file, 'utf8')) as ProbeResult;
    if (!(ENGINES as readonly string[]).includes(result.engine)) throw new Error(`${file}: ${result.engine} is not a registry engine`);
    if (results.has(result.engine as Engine)) throw new Error(`${file}: a second result for ${result.engine}`);
    results.set(result.engine as Engine, result);
  }
  const all = new Map(ENGINES.map((engine) => [engine, results.get(engine) ?? committedResult(engine)]));
  writeFileSync(REGISTRY_YAML, writeProbe(readFileSync(REGISTRY_YAML, 'utf8'), cldr, all));
  for (const [engine, result] of results) writeFileSync(path.join(PROBE_DIR, `${engine}.json`), serializeCommittedProbe(result));
  process.stdout.write(`wrote ${REGISTRY_YAML} and ${PROBE_DIR}/<engine>.json from ${files.length} results\n`);
  return Promise.resolve();
}

/** Take the CLDR snapshot the tests judge against, from unpacked cldr-json. */
function snapshot(args: string[]): Promise<void> {
  const dir = option(args, 'cldr');
  if (dir.endsWith('.json')) throw new Error('--cldr must be the unpacked cldr-json directory the snapshot is taken from');
  const cldr = openCldr(dir);
  const { codes } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
  writeFileSync(CLDR_SNAPSHOT, `${JSON.stringify(snapshotCldr(cldr, codes))}\n`);
  process.stdout.write(`wrote ${CLDR_SNAPSHOT}: CLDR ${cldr.version}, ${codes.length} codes\n`);
  return Promise.resolve();
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const main = command === 'run' ? run : command === 'write' ? write : command === 'snapshot' ? snapshot : undefined;
  if (main === undefined) {
    process.stderr.write(
      'usage: node scripts/registry-probe.ts run <engine> … | write --cldr <dir> <result.json>… | snapshot --cldr <dir>\n',
    );
    process.exitCode = 2;
  } else {
    // Through `then`, so a command that throws before returning its promise is reported like one that rejects.
    Promise.resolve(rest)
      .then(main)
      .catch((error: unknown) => {
        process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
        process.exitCode = 1;
      });
  }
}
