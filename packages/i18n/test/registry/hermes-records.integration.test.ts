/**
 * The Hermes records off a device. `registry/probe/hermes-calendars.json`, which `scripts/probe/hermes-app.ts
 * calendars` writes on each platform, holds the package's own dates of every language whose date locale
 * `DATE_CALENDARS` names, printed in the app: each must print its calendar's year. And every Hermes record was
 * measured on the Hermes that create-gco-app's `react-native` (held to `catalog:expo`) builds an app with, as WebKit's
 * record is held to Playwright's build: an Expo or React Native bump that moves Hermes is red until both re-probes run.
 * The two verdict records judge FormatJS's classes on Hermes, so each names its FormatJS releases and the README
 * publishes them. A FormatJS move asks for no re-probe here.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { DATE_CALENDARS } from '../../src/registry/format.generated.js';
import { LANGUAGES, resolveFormatLocale } from '../../src/registry/index.js';
import { toAsciiDigits } from '../../src/shared/digits.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(here, '../..');
const PROBE_DIR = path.join(PACKAGE_ROOT, 'registry/probe');
const CREATE_GCO_APP = path.resolve(PACKAGE_ROOT, '../../tools/create-gco-app');

const PLATFORMS = ['ios', 'android'] as const;

/** How the Hermes records are re-probed: README "Re-probing the engines". */
const HERMES_REPROBE =
  'in a fresh create-gco-app mobile scaffold (maxTier 3) on an iOS simulator and an Android emulator at the scaffold\'s ' +
  'minSdk: node scripts/probe/hermes-app.ts run <ios|android> … under two device languages, then judge, ' +
  'registry-probe.ts write and pnpm registry:build; and node scripts/probe/hermes-app.ts calendars <ios|android> … ' +
  '(README "Re-probing the engines")';

/** One sample of the package's own dates on a device. */
interface CalendarSample {
  readonly options: Intl.DateTimeFormatOptions;
  readonly format: string;
  readonly parts: readonly { readonly type: string; readonly value: string }[];
}
interface CalendarLanguage {
  readonly locale: string;
  readonly calendar: string;
  readonly samples: readonly CalendarSample[];
}
interface CalendarPlatform {
  readonly build: string;
  readonly measuredAt: string;
  readonly languages: Record<string, CalendarLanguage>;
}
interface CalendarRecord {
  readonly instant: string;
  readonly platforms: Partial<Record<(typeof PLATFORMS)[number], CalendarPlatform>>;
}

/** The Hermes release a record's `build` names. */
const release = (build: string): string | undefined => /"OSS Release Version":"([^"]+)"/u.exec(build)?.[1];

/** `HERMES_VERSION_NAME` of the react-native install create-gco-app's mirror devDependency resolves to. */
function installedHermes(): string {
  const file = path.join(CREATE_GCO_APP, 'node_modules/react-native/sdks/hermes-engine/version.properties');
  if (!existsSync(file)) {
    throw new Error(`${file} is missing: create-gco-app's react-native devDependency is not installed. Run pnpm install.`);
  }
  const version = /^HERMES_VERSION_NAME=(.+)$/mu.exec(readFileSync(file, 'utf8'))?.[1]?.trim();
  if (version === undefined || version === '') throw new Error(`${file} names no HERMES_VERSION_NAME`);
  return version;
}

const calendars = (): CalendarRecord => JSON.parse(readFileSync(path.join(PROBE_DIR, 'hermes-calendars.json'), 'utf8')) as CalendarRecord;

/** The registry languages whose date locale `DATE_CALENDARS` names: th, fa, ps, and azb through fa. */
const inTheFact = LANGUAGES.map((language) => language.code).filter((code) => resolveFormatLocale(code, 'date') in DATE_CALENDARS);

/** The year a sample printed: `year`, or `yearName` (Android labels fa's and ps's Persian year so), digits folded. */
const printedYear = (sample: CalendarSample): string | undefined => {
  const part = sample.parts.find(({ type }) => type === 'year' || type === 'yearName');
  return part === undefined ? undefined : toAsciiDigits(part.value).replace(/\D/gu, '');
};

/** The calendar's year at `instant`, as Node prints it. */
const calendarYear = (locale: string, calendar: string, instant: number): string =>
  toAsciiDigits(
    new Intl.DateTimeFormat(`${locale}-u-ca-${calendar}`, { year: 'numeric', timeZone: 'UTC' })
      .formatToParts(instant)
      .find(({ type }) => type === 'year')?.value ?? '',
  );

describe('the Hermes calendar record', () => {
  it('names th, fa, ps and azb from DATE_CALENDARS', () => {
    expect([...inTheFact].sort()).toEqual(['azb', 'fa', 'ps', 'th']);
  });

  it.each(PLATFORMS)('prints each language’s calendar year on %s, for every language whose date locale has one', (platform) => {
    const record = calendars();
    const instant = Date.parse(record.instant);
    const entry = record.platforms[platform];
    expect(entry, `no ${platform} run in hermes-calendars.json: run calendars ${platform}`).toBeDefined();
    const wrong = inTheFact.flatMap((code) => {
      const language = entry?.languages[code];
      const locale = resolveFormatLocale(code, 'date');
      if (language === undefined) return [`${code}: not in the record`];
      if (language.locale !== locale || language.calendar !== DATE_CALENDARS[locale]) {
        return [`${code}: recorded as ${language.locale} ${language.calendar}`];
      }
      const expected = calendarYear(locale, language.calendar, instant);
      if (language.samples.length === 0) return [`${code}: no samples`];
      return language.samples
        .filter((sample) => printedYear(sample) !== expected)
        .map((sample) => `${code} ${JSON.stringify(sample.options)}: printed ${sample.format}, not the ${language.calendar} year ${expected}`);
    });
    expect(wrong).toEqual([]);
  });

  it('holds no language whose date locale has no calendar in DATE_CALENDARS', () => {
    const record = calendars();
    const extra = PLATFORMS.flatMap((platform) =>
      Object.keys(record.platforms[platform]?.languages ?? {})
        .filter((code) => !inTheFact.includes(code))
        .map((code) => `${platform} ${code}`),
    );
    expect(extra).toEqual([]);
  });
});

describe('the Hermes records’ release', () => {
  it('is the Hermes create-gco-app’s react-native builds an app with', () => {
    const hermes = installedHermes();
    const records = {
      'hermes-ios.json': (JSON.parse(readFileSync(path.join(PROBE_DIR, 'hermes-ios.json'), 'utf8')) as { build: string }).build,
      'hermes-android.json': (JSON.parse(readFileSync(path.join(PROBE_DIR, 'hermes-android.json'), 'utf8')) as { build: string }).build,
      ...Object.fromEntries(PLATFORMS.map((platform) => [`hermes-calendars.json ${platform}`, calendars().platforms[platform]?.build ?? ''])),
    };
    const stale = Object.entries(records)
      .filter(([, build]) => release(build) !== hermes)
      .map(([record, build]) => `${record}: ${String(release(build))}`);
    expect(stale, `create-gco-app's react-native builds Hermes ${hermes}; re-probe ${HERMES_REPROBE}`).toEqual([]);
  });
});

describe('the Hermes records’ FormatJS', () => {
  it('is all seven releases in each record, as the README publishes them', () => {
    const { devDependencies } = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
      devDependencies: Record<string, string>;
    };
    const packages = Object.keys(devDependencies).filter((name) => name.startsWith('@formatjs/intl-')).sort();
    expect(packages).toHaveLength(7);
    const recorded = PLATFORMS.map((platform) => {
      const record = JSON.parse(readFileSync(path.join(PROBE_DIR, `hermes-${platform}.json`), 'utf8')) as { formatjs?: Record<string, string> };
      return record.formatjs ?? {};
    });
    for (const formatjs of recorded) expect(Object.keys(formatjs).sort()).toEqual(packages);
    const readme = readFileSync(path.join(PACKAGE_ROOT, 'README.md'), 'utf8');
    const [, ios, android] = /\*\*Hermes verdicts probed on:\*\*\s+iOS\s([^;]+);\s+Android\s([^;]+?)\.\s/u.exec(readme) ?? [];
    const published = [ios, android].map((list) =>
      Object.fromEntries([...(list ?? '').matchAll(/\b(intl-[a-z]+)\s+(\d+\.\d+\.\d+)/gu)].map(([, name, version]) => [`@formatjs/${name}`, version])),
    );
    expect(published).toEqual(recorded);
  });
});
