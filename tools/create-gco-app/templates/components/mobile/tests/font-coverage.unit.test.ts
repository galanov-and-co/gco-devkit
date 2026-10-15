/**
 * Every character a shipped language prints, against the faces the app bundles
 * for its script (`BUNDLED_FACES`, `src/utils/i18n/type-metrics.ts`).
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
 * the FormatJS polyfill's, as on Hermes. A character a face leaves to the
 * fallback on purpose goes on `FALLBACK_ALLOWED`, which fails on an entry no
 * face lacks.
 *
 * The template bundles no face, so at its defaults the comparison has nothing
 * to compare: the test then proves that it collects every shipped language's
 * text and that a Latin face without U+202F is refused for French. A project
 * that bundles a face lists it in `BUNDLED_FACES` and the check applies to it.
 */
import '@galanov-and-co/i18n/polyfill/react-native';

import * as i18n from '@galanov-and-co/i18n';
import {
  codePointLabel,
  faceCoveringOnly,
  readCmap,
  uncoveredCharacters,
} from '@galanov-and-co/i18n/build';
import { scriptOf } from '@galanov-and-co/i18n/registry';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { loadCatalog } from '@/utils/i18n/catalogs';
import { USER_FACING_LOCALES } from '@/utils/i18n/locales';
import type { Locale } from '@/utils/i18n/locales';
import { activate } from '@/utils/i18n/provider';
import { BUNDLED_FACES, FALLBACK_ALLOWED } from '@/utils/i18n/type-metrics';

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

/** What the package's formatters print in `locale`, as a screen calls them. */
function formatted(locale: string): string[] {
  const tag = i18n.toLocaleTag(locale);
  return [
    i18n.formatNumber(1234567.891, tag),
    i18n.formatNumber(-0.25, tag, { style: 'percent' }),
    i18n.formatNumber(1234.5, tag, { style: 'currency', currency: 'EUR' }),
    i18n.formatNumber(3, tag, { style: 'currency', currency: 'USD', currencyDisplay: 'name' }),
    i18n.formatDate(DAY, tag, { dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC' }),
    i18n.formatRelativeTime({ value: 3, unit: 'day' }, tag),
    i18n.formatRelativeTime({ value: -1, unit: 'hour' }, tag),
    i18n.formatList(['A', 'B', 'C'], tag),
  ];
}

/** Each shipped language's printed text: its catalog's and its formatters'. */
function collect(): Map<string, { catalog: string[]; formatter: string[] }> {
  const printed = new Map<string, { catalog: string[]; formatter: string[] }>();
  for (const locale of USER_FACING_LOCALES) {
    activate(locale as Locale);
    printed.set(locale, {
      catalog: Object.values(loadCatalog(locale) ?? {}).flatMap(textOf),
      formatter: formatted(locale),
    });
  }
  return printed;
}

/** ASCII and Latin-1: a Latin face with no U+202F, the defect's shape. */
const LATIN_WITHOUT_NNBSP = faceCoveringOnly([
  ...Array.from({ length: 0x7f - 0x20 }, (_, i) => 0x20 + i),
  ...Array.from({ length: 0x100 - 0xa0 }, (_, i) => 0xa0 + i),
]);

/** The characters of `texts` each face lacks, after the script's allowlist, as `<face>: U+…`. */
function findings(
  texts: readonly string[],
  faces: readonly { name: string; cmap: ReadonlySet<number> }[],
  allowed: readonly string[],
): string[] {
  return faces.flatMap(({ name, cmap }) =>
    uncoveredCharacters(cmap, texts)
      .filter((code) => !allowed.includes(String.fromCodePoint(code)))
      .map((code) => `${name}: ${codePointLabel(code)}`),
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
        .map((entry) => `${script}: ${codePointLabel(entry.codePointAt(0) ?? 0)}`);
    });
    expect(stale).toEqual([]);
  });

  it('refuses French’s U+202F against a Latin face without it (control)', () => {
    // A spec that ships no French keeps the control on the formatter French prints.
    const french = printed.get('fr');
    const texts = french ? [...french.catalog, ...french.formatter] : ['1 234,5 %'];
    expect(
      findings(texts, [{ name: 'latin-without-nnbsp', cmap: readCmap(LATIN_WITHOUT_NNBSP) }], []),
    ).toContain('latin-without-nnbsp: U+202F');
  });
});
