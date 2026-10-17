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
 * fallback on purpose goes on `FALLBACK_ALLOWED` under that face: an allowance
 * is per face, never per script, so allowing a character for one face does not
 * stop another face of the same script being held to it. The test fails on a
 * key that is not a listed face, an entry that is not one character, and an
 * entry the face is not missing from what its languages print.
 *
 * Which faces are held to it: every `.ttf` and `.otf` under `assets/`, every
 * font file a module under `src/` imports or requires, and every
 * `@expo-google-fonts` face one imports by name must be listed, and each listed
 * face is checked. A face embedded only through the `expo-font` config plugin
 * in `app.config.ts` is not found: list it by hand (a known limit). The
 * template bundles no face, so at its defaults the comparison has nothing to
 * compare and the test proves that it collects every shipped language's text.
 */
import '@galanov-and-co/i18n/polyfill/react-native';

import * as i18n from '@galanov-and-co/i18n';
import { readCmap, uncoveredCharacters } from '@galanov-and-co/i18n/build';
import { getLanguage } from '@galanov-and-co/i18n/registry';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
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

/** Every script under `src/`, tests included. */
function codeFiles(dir = path.join(ROOT, 'src')): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return codeFiles(full);
    return /\.[jt]sx?$/.test(name) && !name.endsWith('.d.ts') ? [full] : [];
  });
}

/** A font file a module names, as a path from the app's root or, in a package, as the package path. */
function fontPath(file: string, specifier: string): string {
  if (specifier.startsWith('.')) {
    return path
      .relative(ROOT, path.resolve(path.dirname(file), specifier))
      .split(path.sep)
      .join('/');
  }
  return specifier.startsWith('@/') ? `src/${specifier.slice(2)}` : specifier;
}

/**
 * The faces the source loads: each font file it imports or requires, and each
 * `@expo-google-fonts` face it imports by name (`HankenGrotesk_400Regular` is
 * `@expo-google-fonts/hanken-grotesk/400Regular/HankenGrotesk_400Regular.ttf`).
 * A package imported without named faces is given as `<package>/`: one of its
 * faces must be listed.
 */
function loadedFaces(): string[] {
  const reference =
    /(?:import\s+(?:([^;'"]*?)\s+from\s+)?|require\(\s*|import\(\s*)['"]([^'"]+)['"]/g;
  return codeFiles().flatMap((file) =>
    [...readFileSync(file, 'utf-8').matchAll(reference)].flatMap(
      ([, names = '', specifier = '']) => {
        if (/\.(ttf|otf)$/i.test(specifier)) return [fontPath(file, specifier)];
        const fonts = /^@expo-google-fonts\/[^/]+$/.exec(specifier)?.[0];
        if (fonts === undefined) return [];
        const faces = [...names.matchAll(/\b([A-Za-z0-9]+)_(\w+)\b/g)].map(
          ([, family = '', cut = '']) => `${fonts}/${cut}/${family}_${cut}.ttf`,
        );
        return faces.length > 0 ? faces : [`${fonts}/`];
      },
    ),
  );
}

/** A listed face's file: a path from the app's root, or a file in an installed package. */
function faceFile(entry: string): string {
  const local = path.join(ROOT, entry);
  return existsSync(local) ? local : createRequire(path.join(ROOT, 'package.json')).resolve(entry);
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

/** The characters of `texts` each face lacks, after that face's own allowances, as `<face>: U+…`. */
function findings(
  texts: readonly string[],
  faces: readonly { name: string; cmap: ReadonlySet<number> }[],
  allowances: Readonly<Record<string, readonly string[]>>,
): string[] {
  return faces.flatMap(({ name, cmap }) =>
    uncoveredCharacters(cmap, texts)
      .filter((code) => !(allowances[name] ?? []).includes(String.fromCodePoint(code)))
      .map((code) => `${name}: ${label(code)}`),
  );
}

/** Each shipped language's text, catalog and formatter output together, of the languages whose script lists `face`. */
function textsFor(printed: ReturnType<typeof collect>, face: string): string[] {
  return [...printed]
    .filter(([locale]) => BUNDLED_FACES[getLanguage(locale)?.script ?? '']?.includes(face))
    .flatMap(([, { catalog, formatter }]) => [...catalog, ...formatter]);
}

describe('font character coverage', () => {
  let printed: ReturnType<typeof collect>;
  beforeAll(() => {
    printed = collect();
  });

  const shippedScripts = new Set(USER_FACING_LOCALES.map((locale) => getLanguage(locale)?.script));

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

  it('keys each bundled face by a script a shipped language is written in', () => {
    expect(Object.keys(BUNDLED_FACES).filter((script) => !shippedScripts.has(script))).toEqual([]);
  });

  it('keys each allowance by a bundled face and allows single characters only', () => {
    const listed = new Set(Object.values(BUNDLED_FACES).flat());
    expect(Object.keys(FALLBACK_ALLOWED).filter((face) => !listed.has(face))).toEqual([]);
    const notOne = Object.values(FALLBACK_ALLOWED)
      .flat()
      .filter((entry) => [...entry].length !== 1);
    expect(notOne).toEqual([]);
  });

  it('finds every character a shipped language prints in each face bundled for its script', () => {
    const faces = new Map(
      Object.entries(BUNDLED_FACES).map(([script, files]) => [
        script,
        files.map((file) => ({ name: file, cmap: readCmap(readFileSync(faceFile(file))) })),
      ]),
    );
    const missing = [...printed].flatMap(([locale, { catalog, formatter }]) => {
      const script = getLanguage(locale)?.script ?? '';
      return findings([...catalog, ...formatter], faces.get(script) ?? [], FALLBACK_ALLOWED).map(
        (finding) => `${locale} ${finding}`,
      );
    });
    expect(missing).toEqual([]);
  });

  it('holds a face to a character another face of its script may leave to the fallback', () => {
    const digitsOnly = new Set([...'1234'].map((char) => char.codePointAt(0) ?? 0));
    const faces = [
      { name: 'assets/fonts/allowed.ttf', cmap: digitsOnly },
      { name: 'assets/fonts/held.ttf', cmap: digitsOnly },
    ];
    const allowances = { 'assets/fonts/allowed.ttf': ['\u202F'] };
    expect(findings(['1\u202F234'], faces, allowances)).toEqual(['assets/fonts/held.ttf: U+202F']);
  });

  it('allows to fall back only a character the face lacks', () => {
    const listed = new Set(Object.values(BUNDLED_FACES).flat());
    const stale = Object.entries(FALLBACK_ALLOWED).flatMap(([face, allowed]) => {
      if (!listed.has(face)) return [];
      const lacked = new Set(
        uncoveredCharacters(readCmap(readFileSync(faceFile(face))), textsFor(printed, face)),
      );
      return allowed
        .filter((entry) => !lacked.has(entry.codePointAt(0) ?? -1))
        .map((entry) => `${face}: ${label(entry.codePointAt(0) ?? 0)}`);
    });
    expect(stale).toEqual([]);
  });

  it('lists every font file under assets/ in BUNDLED_FACES', () => {
    const listed = new Set(Object.values(BUNDLED_FACES).flat());
    expect(fontFiles().filter((file) => !listed.has(file))).toEqual([]);
  });

  it('lists every face the source imports or requires in BUNDLED_FACES', () => {
    const listed = Object.values(BUNDLED_FACES).flat();
    const unlisted = loadedFaces().filter((face) =>
      face.endsWith('/') ? !listed.some((entry) => entry.startsWith(face)) : !listed.includes(face),
    );
    expect(unlisted).toEqual([]);
  });
});
