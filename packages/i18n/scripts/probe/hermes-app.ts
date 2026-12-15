/**
 * The Hermes half of the probe: an app on a simulator or emulator, driven through Metro's inspector.
 *
 *   node scripts/probe/hermes-app.ts run <ios|android> --app <app id> --cldr <dir> --formatjs <app's node_modules> --out <raw.json> [--metro <url>] [--device <name>]
 *   node scripts/probe/hermes-app.ts judge --cldr <dir> --out <result.json> <raw.json> <second raw.json>
 *   node scripts/probe/hermes-app.ts calendars <ios|android> --app <app id> [--out <hermes-calendars.json>] [--metro <url>] [--device <name>]
 *
 * Hermes cannot be driven from Node, and what an app formats with there is this package's `./react-native`
 * entry and the loader `gco-i18n sync` generates, which registers the FormatJS data of the active language
 * only. So `run` probes a development build of an app scaffolded from create-gco-app's mobile component with
 * every registry language (`i18n.maxTier` 3), running against Metro at `--metro`, one language at a time: it
 * stores the language as the person's choice, reloads the app, which starts in that language in a fresh
 * runtime, and runs `probeIntl` from `probe-intl.ts` there for that language alone. The raw output of every
 * language is one file, with the locales each FormatJS class held when the language was probed. A run keeps what
 * it has probed in `<raw.json>.part` and one started again with the same `--out` goes on from there: a
 * development build does not always outlive a few hundred reloads. The run names the FormatJS releases installed in
 * `--formatjs`, the node_modules the app's bundle takes FormatJS from, since the app cannot say which it holds.
 *
 * `judge` judges two such runs of one platform, taken under two device languages, with the `judge` every
 * other engine uses, and writes the result `registry-probe.ts write` reads. `Intl.Collator` is Hermes's own,
 * so a run's default locale is the collator's: the FormatJS classes resolve an unclaimed language to the
 * first data registered, the active language's. The result's `measuredAt` is when the later run ended on its
 * device, so judging the same two runs again writes the same record.
 *
 * `calendars` prints the package's own dates (`formatDate`, `formatDateToParts` of `dist/shared/format/date.js`) in
 * every registry language whose date locale `DATE_CALENDARS` names, each in a runtime the app started in that
 * language (stored as `run` stores it, then reloaded), and writes that platform's samples into
 * `registry/probe/hermes-calendars.json`, keeping the other platform's. A sample whose year is not the
 * calendar's year, as Node prints it, writes nothing and exits non-zero.
 *
 * What `run` needs of the app, by module path: `src/utils/i18n/storage.ts` (`readStored`, `writeStored`),
 * `resolve.ts` (`resolveLanguage`), `provider.tsx` (`deviceTags`), `mode.ts` (`MODE`) and `intl-data.ts`
 * (`loadIntlData`).
 */

import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

import { DATE_CALENDARS } from '../../src/registry/format.generated.ts';
import { toAsciiDigits } from '../../src/shared/digits.ts';
import { REGISTRY_YAML, calendarDates, dateLocale, openCldr, registryCodes, toResult } from '../registry-probe.ts';
import type { ProbeResult } from '../registry-probe.ts';
import type { Cldr } from './cldr.ts';
import { formatjsVersions, runNode } from './engines.ts';
import { buildInputs } from './judge.ts';
import { probeIntl } from './probe-intl.ts';
import type { RawLanguage, RawProbe } from './probe-intl.ts';

/** One platform's run under one device language. */
export interface HermesRun {
  readonly engine: string;
  readonly build: string;
  /** When the run ended on the device. */
  readonly measuredAt: string;
  readonly wallMs: number;
  readonly raw: RawProbe;
  /** Per code, per FormatJS class: the locales whose data was registered when the code was probed. */
  readonly registered: Record<string, Record<string, string[]>>;
  /** The FormatJS releases the app was bundled with, by package. */
  readonly formatjs: Readonly<Record<string, string>>;
}

interface Target {
  readonly appId: string;
  readonly deviceName: string;
  readonly webSocketDebuggerUrl: string;
}

const option = (args: readonly string[], name: string, fallback?: string): string => {
  const i = args.indexOf(`--${name}`);
  const value = i >= 0 ? args[i + 1] : fallback;
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
};

/** `run`'s arguments: the platform, then its options; `--metro` defaults to Metro's own port on this host. */
export function runArguments(args: readonly string[]): { os: 'ios' | 'android'; metro: string; appId: string; out: string; cldr: string; formatjs: string; device: string | undefined } {
  const os = args[0];
  if (os !== 'ios' && os !== 'android') throw new Error('run <ios|android>');
  return {
    os,
    metro: option(args, 'metro', 'http://127.0.0.1:8081'),
    appId: option(args, 'app'),
    out: option(args, 'out'),
    cldr: option(args, 'cldr'),
    formatjs: option(args, 'formatjs'),
    device: args.includes('--device') ? option(args, 'device') : undefined,
  };
}

/** `judge`'s arguments: its options, and exactly two run files. */
export function judgeArguments(args: readonly string[]): { cldr: string; out: string; files: [string, string] } {
  const files = args.filter((a, i) => !a.startsWith('--') && !['--cldr', '--out'].includes(args[i - 1] ?? ''));
  const [first, second] = files;
  if (first === undefined || second === undefined || files.length !== 2) throw new Error('judge takes two runs of one platform');
  return { cldr: option(args, 'cldr'), out: option(args, 'out'), files: [first, second] };
}

/** What the app answers for one language. */
export interface Answer {
  readonly raw: RawProbe;
  readonly registered: Record<string, string[]>;
  readonly deviceDefault: string;
  readonly hermes: Record<string, unknown>;
  readonly osVersion: string;
  readonly ms: number;
}

/** A run's answers, read back from its `.part` file's text: one `[code, answer]` a line. */
export function keptAnswers(text: string): Map<string, Answer> {
  return new Map(
    text
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as [string, Answer]),
  );
}

/**
 * One run from the answers of every code. Refuses a run that saw two device languages or two builds: a device or an
 * app that changed between languages, or a `.part` file of another run.
 */
export function assembleRun(
  { os, appId, measuredAt, formatjs }: Pick<HermesRun, 'measuredAt' | 'formatjs'> & { readonly os: string; readonly appId: string },
  codes: readonly string[],
  probed: ReadonlyMap<string, Answer>,
): HermesRun {
  const languages: Record<string, RawLanguage> = {};
  const registered: HermesRun['registered'] = {};
  const defaults = new Set<string>();
  const builds = new Set<string>();
  let wallMs = 0;
  for (const code of codes) {
    const answer = probed.get(code);
    if (answer === undefined) throw new Error(`no answer for ${code}`);
    languages[code] = answer.raw.languages[code]!;
    registered[code] = answer.registered;
    defaults.add(answer.deviceDefault);
    builds.add(`hermes ${JSON.stringify(answer.hermes)} on ${os} ${answer.osVersion}`);
    wallMs += answer.ms;
  }
  if (defaults.size !== 1 || builds.size !== 1) throw new Error(`the run saw ${[...defaults, ...builds].join(' | ')}`);
  return {
    engine: `hermes-${os}`,
    build: `${[...builds][0]} (${appId}: ./react-native entry, generated loader, each language loaded alone; collator native)`,
    measuredAt,
    wallMs,
    raw: { registryCodes: codes.length, defaultLocale: [...defaults][0]!, languages },
    registered,
    formatjs,
  };
}

/** One sample of the package's own dates on a device. */
export interface CalendarSample {
  readonly options: Intl.DateTimeFormatOptions;
  readonly format: string;
  readonly parts: readonly { readonly type: string; readonly value: string }[];
}

/** One platform's samples in `hermes-calendars.json`. */
export interface CalendarPlatform {
  readonly build: string;
  readonly measuredAt: string;
  readonly languages: Record<string, { readonly locale: string; readonly calendar: string; readonly samples: readonly CalendarSample[] }>;
}

/** `hermes-calendars.json`: the instant every sample prints, and each platform's samples. */
export interface CalendarRecord {
  readonly instant: string;
  readonly platforms: Partial<Record<'ios' | 'android', CalendarPlatform>>;
}

/** What the app answers to {@link calendarsProbe}, for the one language it started in. */
export interface CalendarAnswer {
  readonly hermes: Record<string, unknown>;
  readonly osVersion: string;
  readonly samples: readonly CalendarSample[];
}

export const CALENDAR_INSTANT = '2026-01-15T12:00:00.000Z';
export const CALENDAR_OPTIONS: readonly Intl.DateTimeFormatOptions[] = [
  { dateStyle: 'long', timeZone: 'UTC' },
  { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' },
];
const CALENDARS_JSON = fileURLToPath(new URL('../../registry/probe/hermes-calendars.json', import.meta.url));

/** The registry languages whose date locale `DATE_CALENDARS` names (azb's is fa's). */
export const calendarCodes = (): string[] => [...calendarDates(registryCodes(readFileSync(REGISTRY_YAML, 'utf8')).codes)];

/** `calendars`' arguments: the platform, then its options; `--out` defaults to the package's record. */
export function calendarsArguments(args: readonly string[]): { os: 'ios' | 'android'; metro: string; appId: string; out: string; device: string | undefined } {
  const os = args[0];
  if (os !== 'ios' && os !== 'android') throw new Error('calendars <ios|android>');
  return {
    os,
    metro: option(args, 'metro', 'http://127.0.0.1:8081'),
    appId: option(args, 'app'),
    out: option(args, 'out', CALENDARS_JSON),
    device: args.includes('--device') ? option(args, 'device') : undefined,
  };
}

/** The year a sample printed: `year`, or `yearName` (Android labels the Persian year so), digits folded. */
const printedYear = (sample: CalendarSample): string | undefined => {
  const part = sample.parts.find(({ type }) => type === 'year' || type === 'yearName');
  return part === undefined ? undefined : toAsciiDigits(part.value).replace(/\D/gu, '');
};

/**
 * One platform's record from each language's answer, with each sample whose year is not its calendar's year as Node
 * prints it at {@link CALENDAR_INSTANT}, and each language without an answer, in `wrong`. Refuses answers from two
 * builds: a device or an app that changed between languages.
 */
export function assembleCalendars(
  { os, appId, measuredAt }: { readonly os: string; readonly appId: string; readonly measuredAt: string },
  codes: readonly string[],
  answers: ReadonlyMap<string, CalendarAnswer>,
): { platform: CalendarPlatform; wrong: string[] } {
  const builds = new Set([...answers.values()].map((answer) => `hermes ${JSON.stringify(answer.hermes)} on ${os} ${answer.osVersion}`));
  if (builds.size > 1) throw new Error(`the run saw ${[...builds].join(' | ')}`);
  const wrong: string[] = [];
  const languages: Record<string, CalendarPlatform['languages'][string]> = {};
  for (const code of codes) {
    const locale = dateLocale(code);
    const calendar = DATE_CALENDARS[locale];
    const samples = answers.get(code)?.samples;
    if (calendar === undefined) throw new Error(`${code}: its date locale ${locale} has no calendar in DATE_CALENDARS`);
    if (samples === undefined || samples.length === 0) {
      wrong.push(`${code}: no samples`);
      continue;
    }
    const expected = toAsciiDigits(
      new Intl.DateTimeFormat(`${locale}-u-ca-${calendar}`, { year: 'numeric', timeZone: 'UTC' })
        .formatToParts(Date.parse(CALENDAR_INSTANT))
        .find(({ type }) => type === 'year')?.value ?? '',
    );
    for (const sample of samples) {
      if (printedYear(sample) !== expected) wrong.push(`${code} ${JSON.stringify(sample.options)}: printed ${sample.format}, not the ${calendar} year ${expected}`);
    }
    languages[code] = { locale, calendar, samples };
  }
  const build = `${[...builds][0] ?? 'no answer'} (${appId}: ./react-native entry, the package's formatDate and formatDateToParts)`;
  return { platform: { build, measuredAt, languages }, wrong };
}

/** `previous` with `platform`'s samples in place of its own, the other platform's kept. */
export const withPlatform = (previous: CalendarRecord | undefined, os: 'ios' | 'android', platform: CalendarPlatform): CalendarRecord => ({
  instant: CALENDAR_INSTANT,
  platforms: { ...(previous?.instant === CALENDAR_INSTANT ? previous.platforms : {}), [os]: platform },
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The app's modules by path, in the app's runtime: an initialized module's exports, or a throw. */
const MODULES = `
  var modules = Array.from(__r.getModules().entries());
  function app(suffix) {
    for (var i = 0; i < modules.length; i++) {
      var m = modules[i][1];
      if (m.isInitialized && String(m.verboseName || '').endsWith(suffix)) return __r(modules[i][0]);
    }
    throw new Error('no initialized module ' + suffix);
  }`;

/** Whether the runtime is one started after {@link store} ran, with every module {@link probe} reads in. */
const ready = (os: string): string => `(function () {
  if (typeof __r !== 'function' || globalThis.__probed !== undefined) return false;
  ${MODULES}
  try {
    ['provider.tsx', 'storage.ts', 'resolve.ts', 'mode.ts', 'intl-data.ts'].forEach(function (file) { app('src/utils/i18n/' + file); });
    app('Libraries/Utilities/Platform.${os}.js');
    return true;
  } catch (e) {
    return false;
  }
})()`;

/**
 * Keep `language` as the person's choice. `restartedFor` is the direction the app would restart to reach, so
 * it starts once, without the restart a change of layout direction asks for.
 */
const store = (language: string | undefined, direction: string | undefined): string => `(function () {
  ${MODULES}
  app('src/utils/i18n/storage.ts').writeStored({ language: ${JSON.stringify(language)}, restartedFor: ${JSON.stringify(direction)} });
  globalThis.__probed = true;
  return true;
})()`;

/**
 * The package's dates for `code` in a runtime the app started in `code`, its FormatJS data registered, by the date
 * module's path whether initialized or not; a missing date module, two, or one without both functions throw, never an
 * empty answer.
 */
export const calendarsProbe = (os: string, code: string): string => `(function () {
  ${MODULES}
  var stored = app('src/utils/i18n/storage.ts').readStored().language;
  var starts = app('src/utils/i18n/resolve.ts').resolveLanguage(stored, app('src/utils/i18n/provider.tsx').deviceTags(), app('src/utils/i18n/mode.ts').MODE);
  if (starts !== ${JSON.stringify(code)}) throw new Error('the app starts in ' + starts + ', not ${code}');
  // Startup has made this call or is about to: either way the data is this language's alone.
  app('src/utils/i18n/intl-data.ts').loadIntlData(starts);
  var entries = Array.from(__r.getModules().entries()).filter(function (entry) {
    return String(entry[1].verboseName || '').endsWith('i18n/dist/shared/format/date.js');
  });
  if (entries.length !== 1) throw new Error('the app holds ' + entries.length + ' modules i18n/dist/shared/format/date.js, not one');
  var dates = __r(entries[0][0]);
  if (typeof dates.formatDate !== 'function' || typeof dates.formatDateToParts !== 'function') {
    throw new Error('i18n/dist/shared/format/date.js exports no formatDate or formatDateToParts');
  }
  var instant = Date.parse(${JSON.stringify(CALENDAR_INSTANT)});
  var samples = ${JSON.stringify(CALENDAR_OPTIONS)}.map(function (options) {
    return { options: options, format: dates.formatDate(instant, starts, options), parts: dates.formatDateToParts(instant, starts, options) };
  });
  return JSON.stringify({
    hermes: HermesInternal.getRuntimeProperties(),
    osVersion: String(app('Libraries/Utilities/Platform.${os}.js').default.Version),
    samples: samples,
  });
})()`;

/** Probe `code` in a runtime the app started in `code`. */
const probe = (os: string, code: string, input: unknown): string => `(function () {
  ${MODULES}
  var stored = app('src/utils/i18n/storage.ts').readStored().language;
  var starts = app('src/utils/i18n/resolve.ts').resolveLanguage(stored, app('src/utils/i18n/provider.tsx').deviceTags(), app('src/utils/i18n/mode.ts').MODE);
  if (starts !== ${JSON.stringify(code)}) throw new Error('the app starts in ' + starts + ', not ${code}');
  // Startup has made this call or is about to: either way the data is this language's alone.
  app('src/utils/i18n/intl-data.ts').loadIntlData(starts);
  var registered = {};
  ['PluralRules', 'NumberFormat', 'DateTimeFormat', 'RelativeTimeFormat', 'ListFormat'].forEach(function (name) {
    if (Intl[name].polyfilled !== true) throw new Error('Intl.' + name + ' is not the FormatJS class');
    registered[name] = Object.keys(Intl[name].localeData);
  });
  return JSON.stringify({
    raw: (${probeIntl.toString()})([${JSON.stringify(code)}], ${JSON.stringify({ [code]: input })}),
    registered: registered,
    deviceDefault: new Intl.Collator().resolvedOptions().locale,
    hermes: HermesInternal.getRuntimeProperties(),
    osVersion: String(app('Libraries/Utilities/Platform.${os}.js').default.Version),
  });
})()`;

/** The app's page on Metro's inspector; a reload replaces it, so it is looked up before every call. */
async function target(metro: string, appId: string, device: string | undefined): Promise<Target | undefined> {
  const pages = (await (await fetch(`${metro}/json`)).json()) as Target[];
  return pages.filter((page) => page.appId === appId && (device === undefined || page.deviceName.includes(device))).at(-1);
}

/** Send one inspector command to the app; `Runtime.evaluate` answers with the expression's value. */
async function send(metro: string, page: Target, method: string, params: Record<string, unknown>): Promise<unknown> {
  // Metro refuses an inspector connection without its own origin.
  const socket = new WebSocket(page.webSocketDebuggerUrl, { headers: { origin: metro } });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 20_000);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
      socket.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`${method}: the inspector connection failed`));
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(String(event.data)) as {
          id?: number;
          result?: { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string } } };
        };
        if (message.id !== 1) return;
        clearTimeout(timer);
        const thrown = message.result?.exceptionDetails;
        if (thrown !== undefined) reject(new Error(thrown.exception?.description ?? JSON.stringify(thrown)));
        else resolve(message.result?.result?.value);
      };
    });
  } finally {
    socket.close();
  }
}

/** Each registry language's layout direction, for {@link store}. */
const directionsOf = (yaml: string): Record<string, string> =>
  Object.fromEntries((parse(yaml) as { languages: { code: string; direction: string }[] }).languages.map((l) => [l.code, l.direction]));

/** Evaluate an expression in the app, and reload the app and wait for the runtime that replaces this one. */
function drive(os: string, metro: string, appId: string, device: string | undefined): { evaluate: (expression: string) => Promise<unknown>; restart: () => Promise<void> } {
  const evaluate = async (expression: string): Promise<unknown> => {
    const page = await target(metro, appId, device);
    if (page === undefined) throw new Error(`${appId} has no inspector page at ${metro}`);
    return send(metro, page, 'Runtime.evaluate', { expression, returnByValue: true });
  };
  const restart = async (): Promise<void> => {
    const page = await target(metro, appId, device);
    if (page === undefined) throw new Error(`${appId} has no inspector page at ${metro}`);
    void send(metro, page, 'Page.reload', {}).catch(() => undefined);
    for (let waited = 0; waited < 60_000; waited += 250) {
      await sleep(250);
      if ((await evaluate(ready(os)).catch(() => false)) === true) return;
    }
    throw new Error('the app did not come back from a reload');
  };
  return { evaluate, restart };
}

async function run(args: string[]): Promise<void> {
  const { os, metro, appId, out, cldr, formatjs: installed, device } = runArguments(args);
  // Before the probe, so a wrong path costs no run.
  const formatjs = formatjsVersions(installed);
  const yaml = readFileSync(REGISTRY_YAML, 'utf8');
  const { codes, scripts } = registryCodes(yaml);
  const directions = directionsOf(yaml);
  // The collation inputs come from CLDR; the snapshot the tests judge against holds them for every code.
  const { inputs } = buildInputs(codes, scripts, openCldr(cldr));
  const { evaluate, restart } = drive(os, metro, appId, device);

  const part = `${out}.part`;
  const probed = keptAnswers(existsSync(part) ? readFileSync(part, 'utf8') : '');
  for (const code of codes) {
    if (!probed.has(code)) {
      const started = performance.now();
      await evaluate(store(code, directions[code]));
      await restart();
      const answer = { ...(JSON.parse((await evaluate(probe(os, code, inputs[code]))) as string) as Answer), ms: performance.now() - started };
      appendFileSync(part, `${JSON.stringify([code, answer])}\n`);
      probed.set(code, answer);
    }
    process.stdout.write(`${code} `);
  }
  await evaluate(store(undefined, undefined));
  await restart();
  const result = assembleRun({ os, appId, measuredAt: new Date().toISOString(), formatjs }, codes, probed);
  writeFileSync(out, `${JSON.stringify(result)}\n`);
  rmSync(part);
  process.stdout.write(`\n${result.engine}: ${result.build}; default locale ${result.raw.defaultLocale}; written ${out}\n`);
}

async function calendars(args: string[]): Promise<void> {
  const { os, metro, appId, out, device } = calendarsArguments(args);
  const directions = directionsOf(readFileSync(REGISTRY_YAML, 'utf8'));
  const { evaluate, restart } = drive(os, metro, appId, device);
  const codes = calendarCodes();
  const answers = new Map<string, CalendarAnswer>();
  for (const code of codes) {
    await evaluate(store(code, directions[code]));
    await restart();
    answers.set(code, JSON.parse((await evaluate(calendarsProbe(os, code))) as string) as CalendarAnswer);
    process.stdout.write(`${code} `);
  }
  await evaluate(store(undefined, undefined));
  await restart();
  const { platform, wrong } = assembleCalendars({ os, appId, measuredAt: new Date().toISOString() }, codes, answers);
  process.stdout.write(`${JSON.stringify(platform, undefined, 2)}\n`);
  if (wrong.length > 0) {
    process.stderr.write(`hermes-${os}: not the language's calendar, nothing written:\n${wrong.join('\n')}\n`);
    process.exitCode = 1;
    return;
  }
  const previous = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as CalendarRecord) : undefined;
  writeFileSync(out, `${JSON.stringify(withPlatform(previous, os, platform), undefined, 2)}\n`);
  process.stdout.write(`hermes-${os}: ${codes.join(', ')} in their calendars; written ${out}\n`);
}

/** Two runs of one platform, under two device languages, as the result `registry-probe.ts write` reads. */
export function judgeRuns(first: HermesRun, second: HermesRun, cldr: Cldr): ProbeResult {
  if (first.engine !== second.engine || first.build !== second.build) throw new Error(`${first.engine} ${first.build} is not ${second.engine} ${second.build}`);
  const [firstOn, secondOn] = [first, second].map((each) => JSON.stringify(each.formatjs));
  if (firstOn !== secondOn) throw new Error(`FormatJS ${firstOn} is not ${secondOn}`);
  if (first.raw.defaultLocale === second.raw.defaultLocale) throw new Error(`both runs were under ${first.raw.defaultLocale}`);
  const ended = [first.measuredAt, second.measuredAt].map((at) => new Date(at));
  if (ended.some((at) => Number.isNaN(at.getTime()))) throw new Error('a run does not say when it ended (measuredAt)');
  const measuredAt = new Date(Math.max(...ended.map((at) => at.getTime()))).toISOString();
  const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
  const reference = runNode(codes, buildInputs(codes, scripts, cldr).inputs).raw;
  const wallMs = first.wallMs + second.wallMs;
  const judged = toResult(first.engine, first, { codes, cldr, reference, wallMs, extra: { registered: first.registered }, second: second.raw, measuredAt });
  return { ...judged, formatjs: first.formatjs };
}

function judge(args: string[]): Promise<void> {
  const { cldr, out, files } = judgeArguments(args);
  const [first, second] = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as HermesRun) as [HermesRun, HermesRun];
  const result = judgeRuns(first, second, openCldr(cldr));
  writeFileSync(out, `${JSON.stringify(result)}\n`);
  process.stdout.write(`${result.engine}: ${result.build}; ${result.defaultLocale} and ${String(result.secondDefaultLocale)}; written ${out}\n`);
  return Promise.resolve();
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const main = command === 'run' ? run : command === 'judge' ? judge : command === 'calendars' ? calendars : undefined;
  if (main === undefined) {
    process.stderr.write(
      'usage: node scripts/probe/hermes-app.ts run <ios|android> … | judge --cldr <dir> --out <result.json> <raw.json> <raw.json> | calendars <ios|android> --app <app id> …\n',
    );
    process.exitCode = 2;
  } else {
    main(rest).catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
      process.exitCode = 1;
    });
  }
}
