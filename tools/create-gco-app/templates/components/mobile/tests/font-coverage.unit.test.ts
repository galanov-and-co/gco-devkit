/**
 * Every character a shipped language prints, against the faces the app bundles
 * for its script (`BUNDLED_FACES`, `src/utils/i18n/bundled-faces.ts`).
 *
 * A character the face lacks is drawn by the platform's fallback face, with its
 * own advance and metrics: French's U+202F NARROW NO-BREAK SPACE, in every
 * French number `Intl` prints and before French `?`, `!`, `:` and `;`, came out
 * as a wide gap on iOS in an app whose Latin face had no glyph for it. So each
 * face is held to the characters its languages print, not to the script it is
 * said to cover.
 *
 * What a language prints: the literal text of its compiled catalog (every
 * select and plural branch, tag contents included) and the package's formatters'
 * output once the app's startup call, `activate`, has loaded its `Intl` data,
 * the FormatJS polyfill's, as on Hermes: every month and weekday name, in a
 * date and on its own, and every relative-time unit. A character a face leaves to the
 * fallback on purpose goes on `FALLBACK_ALLOWED`, which fails on an entry no
 * face lacks.
 *
 * Every `.ttf` and `.otf` under `assets/` must be listed, so a face cannot ship
 * unchecked. The template bundles no face, so at its defaults the comparison
 * has nothing to compare and the test proves that it collects every shipped
 * language's text.
 */
import '@galanov-and-co/i18n/polyfill/react-native';

import * as i18n from '@galanov-and-co/i18n';
import { readCmap, uncoveredCharacters } from '@galanov-and-co/i18n/build';
import { scriptOf } from '@galanov-and-co/i18n/registry';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { BUNDLED_FACES, FALLBACK_ALLOWED } from '@/utils/i18n/bundled-faces';
import { loadCatalog } from '@/utils/i18n/catalogs';
import { USER_FACING_LOCALES } from '@/utils/i18n/locales';
import { activate } from '@/utils/i18n/provider';

const ROOT = path.resolve(__dirname, '..');

/** The literal text of a compiled message, or of a branch of one (`@galanov-and-co/i18n`'s form). */
function textOf(message: unknown): string[] {
  if (typeof message === 'string') return [message];
  return Array.isArray(message) ? message.flatMap(nodeText) : [];
}

/** A node's text: a string; a tag's children; a select's or plural's branches. Arguments and `#` print none. */
function nodeText(node: unknown): string[] {
  if (typeof node === 'string') return [node];
  if (!Array.isArray(node) || node.length < 2) return [];
  const [, second, branches] = node as [string, unknown, unknown];
  if (typeof second !== 'number' || second === 0) return node.slice(1).flatMap(nodeText);
  if (second < 4 && branches !== null && typeof branches === 'object') {
    return Object.values(branches).flatMap(textOf);
  }
  return [];
}

const DAY = new Date(Date.UTC(2026, 0, 15, 12, 30));
const UTC = { timeZone: 'UTC' } as const;
/** Each month's 15th, and the seven days from Sunday 11 January 2026. */
const MONTHS = Array.from({ length: 12 }, (_, month) => new Date(Date.UTC(2026, month, 15)));
const WEEKDAYS = Array.from({ length: 7 }, (_, day) => new Date(Date.UTC(2026, 0, 11 + day)));
const UNITS = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second'] as const;

/** Every month's and weekday's long name in `locale`, on its own. */
function names(locale: string): string[] {
  const tag = i18n.toLocaleTag(locale);
  return [
    ...MONTHS.map((month) => i18n.formatDate(month, tag, { month: 'long', ...UTC })),
    ...WEEKDAYS.map((day) => i18n.formatDate(day, tag, { weekday: 'long', ...UTC })),
  ];
}

/** What the package's formatters print in `locale`, as a screen calls them. */
function formatted(locale: string): string[] {
  const tag = i18n.toLocaleTag(locale);
  return [
    ...names(locale),
    i18n.formatNumber(1234567.891, tag),
    i18n.formatNumber(-0.25, tag, { style: 'percent' }),
    i18n.formatNumber(1234.5, tag, { style: 'currency', currency: 'EUR' }),
    i18n.formatNumber(3, tag, { style: 'currency', currency: 'USD', currencyDisplay: 'name' }),
    i18n.formatDate(DAY, tag, { dateStyle: 'full', timeStyle: 'short', ...UTC }),
    ...MONTHS.map((month) => i18n.formatDate(month, tag, { dateStyle: 'long', ...UTC })),
    ...UNITS.flatMap((unit) =>
      [-1, 0, 1, 2, 5].flatMap((value) =>
        (['always', 'auto'] as const).map((numeric) =>
          i18n.formatRelativeTime({ value, unit }, tag, { numeric }),
        ),
      ),
    ),
    i18n.formatList(['A', 'B', 'C'], tag),
  ];
}

/** Every font file under `assets/`, as a path from the app's root. */
function fontFiles(dir = path.join(ROOT, 'assets')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return fontFiles(full);
    return /\.(ttf|otf)$/i.test(name) ? [path.relative(ROOT, full).split(path.sep).join('/')] : [];
  });
}

/** `U+XXXX`, as the findings name a code point. */
function label(code: number): string {
  return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}

/** Each shipped language's printed text: its catalog's and its formatters'. */
function collect(): Map<string, { catalog: string[]; formatter: string[] }> {
  const printed = new Map<string, { catalog: string[]; formatter: string[] }>();
  for (const locale of USER_FACING_LOCALES) {
    activate(locale);
    printed.set(locale, {
      catalog: Object.values(loadCatalog(locale) ?? {}).flatMap(textOf),
      formatter: formatted(locale),
    });
  }
  return printed;
}

/** The characters of `texts` each face lacks, after the script's allowlist, as `<face>: U+…`. */
function findings(
  texts: readonly string[],
  faces: readonly { name: string; cmap: ReadonlySet<number> }[],
  allowed: readonly string[],
): string[] {
  return faces.flatMap(({ name, cmap }) =>
    uncoveredCharacters(cmap, texts)
      .filter((code) => !allowed.includes(String.fromCodePoint(code)))
      .map((code) => `${name}: ${label(code)}`),
  );
}

describe('font character coverage', () => {
  let printed: ReturnType<typeof collect>;
  beforeAll(() => {
    printed = collect();
  });

  const shippedScripts = new Set(USER_FACING_LOCALES.map((locale) => scriptOf(locale)));

  it('collects the catalog text and formatter output of every shipped language', () => {
    expect([...printed.keys()]).toEqual([...USER_FACING_LOCALES]);
    const empty = [...printed]
      .filter(([, { catalog, formatter }]) => catalog.join('') === '' || formatter.join('') === '')
      .map(([locale]) => locale);
    expect(empty).toEqual([]);
  });

  it('formats twelve distinct month names and seven distinct weekday names in each', () => {
    const short = USER_FACING_LOCALES.filter((locale) => {
      activate(locale);
      const all = names(locale);
      return new Set(all.slice(0, 12)).size !== 12 || new Set(all.slice(12)).size !== 7;
    });
    expect(short).toEqual([]);
  });

  it('keys each bundled face and allowance by a script a shipped language is written in', () => {
    const keys = [...Object.keys(BUNDLED_FACES), ...Object.keys(FALLBACK_ALLOWED)];
    expect(keys.filter((script) => !shippedScripts.has(script))).toEqual([]);
    const notOne = Object.values(FALLBACK_ALLOWED)
      .flat()
      .filter((entry) => [...entry].length !== 1);
    expect(notOne).toEqual([]);
  });

  it('finds every character a shipped language prints in each face bundled for its script', () => {
    const faces = new Map(
      Object.entries(BUNDLED_FACES).map(([script, files]) => [
        script,
        files.map((file) => ({ name: file, cmap: readCmap(readFileSync(path.join(ROOT, file))) })),
      ]),
    );
    const missing = [...printed].flatMap(([locale, { catalog, formatter }]) => {
      const script = scriptOf(locale) ?? '';
      return findings(
        [...catalog, ...formatter],
        faces.get(script) ?? [],
        FALLBACK_ALLOWED[script] ?? [],
      ).map((finding) => `${locale} ${finding}`);
    });
    expect(missing).toEqual([]);
  });

  it('allows to fall back only a character a bundled face lacks', () => {
    const stale = Object.entries(FALLBACK_ALLOWED).flatMap(([script, allowed]) => {
      const cmaps = (BUNDLED_FACES[script] ?? []).map((file) =>
        readCmap(readFileSync(path.join(ROOT, file))),
      );
      const texts = [...printed]
        .filter(([locale]) => scriptOf(locale) === script)
        .flatMap(([, { catalog, formatter }]) => [...catalog, ...formatter]);
      const lacked = new Set(cmaps.flatMap((cmap) => uncoveredCharacters(cmap, texts)));
      return allowed
        .filter((entry) => !lacked.has(entry.codePointAt(0) ?? -1))
        .map((entry) => `${script}: ${label(entry.codePointAt(0) ?? 0)}`);
    });
    expect(stale).toEqual([]);
  });

  it('lists every font file under assets/ in BUNDLED_FACES', () => {
    const listed = new Set(Object.values(BUNDLED_FACES).flat());
    expect(fontFiles().filter((file) => !listed.has(file))).toEqual([]);
  });
});
