/**
 * Properties of the pseudo-locale transform.
 *
 * Written against the DEFECT CLASSES the transform exists to expose, not against
 * its output, so a test says why it exists without reading the implementation:
 *
 *  - accents      → a string that never reached the catalog
 *  - padding      → a fixed-width container
 *  - brackets     → a concatenation
 *  - preservation → a placeholder, an ICU token or inline markup mangled into
 *                   something the runtime cannot resolve
 *
 * Two things every assertion here is deliberately careful about:
 *
 *  **Denominators.** "No unaccented letter survives" is an ABSENCE assertion and
 *  passes on an empty string, an empty catalog and a transform that returned its
 *  input's brackets and nothing else. Every such case carries a positive control
 *  proving it measured something.
 *
 *  **Determinism, not idempotence.** A padding transform does not have
 *  idempotence and must not be given it: brackets nest and padding compounds. So
 *  the property is that repeated CALLS on the same input agree — and there is an
 *  explicit assertion that `f(f(x)) !== f(x)`, so a future "simplification" into
 *  an idempotent transform fails here rather than silently halving the padding
 *  of a re-run catalog.
 */

import { describe, expect, it } from 'vitest';

import {
  PSEUDO_CLOSE_DELIMITER,
  PSEUDO_OPEN_DELIMITER,
  PSEUDO_PADDING_RATIO,
  pseudoLocalizeCatalog,
  pseudoLocalizeCatalogJson,
  pseudoLocalizeValue,
} from './pseudo-transform.ts';

/** Code points, the counting basis the transform itself uses. */
function len(value: string): number {
  return [...value].length;
}

/** Everything OUTSIDE a balanced `{…}` group — the part that must be accented. */
function outsideBraces(value: string): string {
  let out = '';
  let depth = 0;
  for (const char of value) {
    if (char === '{') {
      depth += 1;
      continue;
    }
    if (char === '}') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0) out += char;
  }
  return out;
}

/**
 * A transformed value with its delimiters removed — what the padding assertions
 * measure, so a delimiter can never be counted as padding.
 */
function body(transformed: string): string {
  return transformed.slice(
    PSEUDO_OPEN_DELIMITER.length,
    transformed.length - PSEUDO_CLOSE_DELIMITER.length,
  );
}

const ASCII_LETTER = /[A-Za-z]/;

/**
 * The messages the properties are exercised over. Hand-written rather than
 * generated: each entry names a construct `portfolio/rules/i18n.md` §3 permits, so a
 * failure points at the construct rather than at a random seed.
 */
const SAMPLES: Readonly<Record<string, string>> = {
  plain: 'Your application is ready. Start building here.',
  short: 'Count',
  placeholder: '{title} — preview image',
  twoPlaceholders: 'Hello {firstName} {lastName}, welcome back.',
  inlineMarkup: 'Use the {#strong}counter{/strong} below to verify client hydration.',
  icuPlural: 'You have {count, plural, one {# message} other {# messages}} waiting.',
  icuSelect: '{gender, select, female {She} male {He} other {They}} replied to the thread.',
  punctuationOnly: '— · —',
  empty: '',
};

/**
 * A catalog fixture in the day-zero catalog's shape: the `$schema` metadata key
 * plus dot-namespaced messages, one of them carrying inline markup.
 *
 * INLINED, not read from `messages/`. This file runs in TWO places: this
 * project's own unit suite, where the catalog is named by the manifest
 * (`messages/<defaultLocale>.json`), and the scaffolder's, where the template it
 * came from is named `messages/__locale__.json` instead. A test reaching for
 * either filename is red in the other place. This project's REAL catalogs are
 * covered by `pnpm i18n:pseudo:check` and by
 * `src/i18n/catalog-parity.unit.test.ts`.
 */
const DEFAULT_CATALOG_JSON = `${JSON.stringify(
  {
    $schema: 'https://inlang.com/schema/inlang-message-format',
    'home.tagline': 'Your application is ready. Start building here.',
    'home.counterLabel': 'Count',
    'home.markupExample': 'Use the {#strong}counter{/strong} below to verify client hydration.',
    'seo.ogImageAlt': '{title} — preview image',
  },
  null,
  2,
)}\n`;

describe('pseudoLocalizeValue — brackets', () => {
  it('the delimiters are the documented brackets', () => {
    // Pinned for the same reason the padding ratio is: every assertion below
    // reads the constants, so emptying one would make the whole group pass
    // vacuously — measured, that inversion failed exactly one test until this
    // one existed.
    expect(PSEUDO_OPEN_DELIMITER).toBe('[');
    expect(PSEUDO_CLOSE_DELIMITER).toBe(']');
  });

  it.each(Object.entries(SAMPLES))('delimits %s at both ends', (_name, value) => {
    const out = pseudoLocalizeValue(value);
    expect(out.startsWith(PSEUDO_OPEN_DELIMITER)).toBe(true);
    expect(out.endsWith(PSEUDO_CLOSE_DELIMITER)).toBe(true);
  });

  it('adds exactly one delimiter pair, so a concatenation of two messages shows two', () => {
    const one = pseudoLocalizeValue(SAMPLES['plain']!);
    expect([...one].filter((c) => c === PSEUDO_OPEN_DELIMITER)).toHaveLength(1);
    expect([...one].filter((c) => c === PSEUDO_CLOSE_DELIMITER)).toHaveLength(1);

    // The defect class itself: two resolved messages glued together carry two
    // pairs, which is what makes a concatenation visible on screen.
    const glued = one + pseudoLocalizeValue(SAMPLES['short']!);
    expect([...glued].filter((c) => c === PSEUDO_OPEN_DELIMITER)).toHaveLength(2);
  });
});

describe('pseudoLocalizeValue — accents', () => {
  it.each(Object.entries(SAMPLES))('leaves no ASCII letter unaccented in %s', (_name, value) => {
    expect(outsideBraces(pseudoLocalizeValue(value))).not.toMatch(ASCII_LETTER);
  });

  it('the accent assertion has a denominator: the samples contain ASCII letters to accent', () => {
    const accentable = Object.entries(SAMPLES).filter(([, value]) =>
      ASCII_LETTER.test(outsideBraces(value)),
    );
    // `empty` and `punctuationOnly` are deliberately in the set and contribute
    // nothing here — the assertion above passes on them vacuously, and this is
    // what says the rest do not.
    expect(accentable.map(([name]) => name)).toEqual([
      'plain',
      'short',
      'placeholder',
      'twoPlaceholders',
      'inlineMarkup',
      'icuPlural',
      'icuSelect',
    ]);
  });

  it('accents the text BETWEEN inline-markup tags, not only around them', () => {
    // `{#strong}counter{/strong}` — the tags are two groups and `counter` is
    // plain text between them. A transform that skipped "anything in braces"
    // wholesale would leave this word unaccented and read as a missing string.
    const out = pseudoLocalizeValue(SAMPLES['inlineMarkup']!);
    expect(out).toContain('{#strong}çöûñţéŕ{/strong}');
  });
});

describe('pseudoLocalizeValue — padding', () => {
  it.each(Object.entries(SAMPLES))('expands %s by at least the padding ratio', (_name, value) => {
    // Measured on the DELIMITED-STRIPPED body, so the two brackets cannot pay
    // for the padding. Measured on the whole output this row has no teeth on a
    // short string: `'Count'` is 5 code points, the requirement is 6.75, and the
    // brackets alone give 7 — dropping padding for short values passed.
    expect(len(body(pseudoLocalizeValue(value)))).toBeGreaterThanOrEqual(
      len(value) * (1 + PSEUDO_PADDING_RATIO),
    );
  });

  it('the padding ratio is the documented 35%', () => {
    // `portfolio/overview/i18n.md` § "The pseudo-locale". Asserted on the constant so
    // the figure has one home and the ratio assertions above cannot drift from
    // the documentation by both moving together.
    expect(PSEUDO_PADDING_RATIO).toBe(0.35);
  });

  it('pads with wrappable characters, so padding never overflows a container by itself', () => {
    const padded = pseudoLocalizeValue('x'.repeat(80));
    const padding = padded.slice(padded.indexOf('ẋ'.repeat(80)) + 80, -1);
    expect(len(padding)).toBeGreaterThan(0);
    expect(padding).toContain(' ');
  });
});

describe('pseudoLocalizeValue — preservation', () => {
  it('preserves a single-brace placeholder byte-identically', () => {
    expect(pseudoLocalizeValue(SAMPLES['placeholder']!)).toContain('{title}');
  });

  it('preserves every placeholder in a multi-placeholder message', () => {
    const out = pseudoLocalizeValue(SAMPLES['twoPlaceholders']!);
    expect(out).toContain('{firstName}');
    expect(out).toContain('{lastName}');
  });

  it('preserves ICU plural tokens byte-identically', () => {
    expect(pseudoLocalizeValue(SAMPLES['icuPlural']!)).toContain(
      '{count, plural, one {# message} other {# messages}}',
    );
  });

  it('preserves ICU select tokens byte-identically', () => {
    expect(pseudoLocalizeValue(SAMPLES['icuSelect']!)).toContain(
      '{gender, select, female {She} male {He} other {They}}',
    );
  });

  it('preserves Paraglide inline markup tags byte-identically', () => {
    const out = pseudoLocalizeValue(SAMPLES['inlineMarkup']!);
    expect(out).toContain('{#strong}');
    expect(out).toContain('{/strong}');
  });

  it('preserves an unterminated brace run rather than accenting a partial placeholder', () => {
    expect(pseudoLocalizeValue('Broken {name')).toContain('{name');
  });
});

describe('pseudoLocalizeValue — determinism', () => {
  it.each(Object.entries(SAMPLES))('returns the same output for %s on every call', (_n, value) => {
    expect(pseudoLocalizeValue(value)).toBe(pseudoLocalizeValue(value));
  });

  it('is NOT idempotent, and must not be made so', () => {
    // Padding compounds and brackets nest. A transform that satisfied
    // `f(f(x)) === f(x)` would have stopped padding a value that already looked
    // transformed — which is exactly what a re-run over its own output is.
    const once = pseudoLocalizeValue(SAMPLES['plain']!);
    expect(pseudoLocalizeValue(once)).not.toBe(once);
    expect(len(pseudoLocalizeValue(once))).toBeGreaterThan(len(once));
  });
});

describe('pseudoLocalizeCatalog', () => {
  const source = JSON.parse(DEFAULT_CATALOG_JSON) as Record<string, unknown>;
  const out = pseudoLocalizeCatalog(source);

  it('has the default catalog’s key set, in order', () => {
    expect(Object.keys(out)).toEqual(Object.keys(source));
  });

  it('preserves `$`-prefixed metadata keys and values byte-identically', () => {
    // Denominator: the source must actually carry one, or this passes on a
    // catalog whose `$schema` was dropped.
    const metadataKeys = Object.keys(source).filter((key) => key.startsWith('$'));
    expect(metadataKeys).toContain('$schema');
    for (const key of metadataKeys) expect(out[key]).toBe(source[key]);
  });

  it('changes every message value', () => {
    const messageKeys = Object.keys(source).filter((key) => !key.startsWith('$'));
    expect(messageKeys.length).toBeGreaterThan(0);
    for (const key of messageKeys) expect(out[key]).not.toBe(source[key]);
  });
});

describe('pseudoLocalizeCatalogJson', () => {
  it('emits Prettier-canonical JSON: two-space indent, one trailing newline', () => {
    const emitted = pseudoLocalizeCatalogJson(DEFAULT_CATALOG_JSON);
    expect(emitted.endsWith('}\n')).toBe(true);
    expect(emitted.split('\n')[1]).toMatch(/^ {2}"/);
    expect(emitted).not.toMatch(/\n\n$/);
  });

  it('is deterministic over the real day-zero catalog', () => {
    expect(pseudoLocalizeCatalogJson(DEFAULT_CATALOG_JSON)).toBe(
      pseudoLocalizeCatalogJson(DEFAULT_CATALOG_JSON),
    );
  });

  it('round-trips to a catalog with the source key set and no source value', () => {
    const emitted = JSON.parse(pseudoLocalizeCatalogJson(DEFAULT_CATALOG_JSON)) as Record<
      string,
      unknown
    >;
    const source = JSON.parse(DEFAULT_CATALOG_JSON) as Record<string, unknown>;
    expect(Object.keys(emitted)).toEqual(Object.keys(source));

    const shared = Object.entries(emitted).filter(
      ([key, value]) => !key.startsWith('$') && value === source[key],
    );
    expect(shared).toEqual([]);
  });
});
