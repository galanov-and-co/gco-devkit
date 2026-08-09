/**
 * The `en-XA` pseudo-locale transform: accents, padding, bracket delimiters.
 *
 * TWO COPIES OF THIS FILE EXIST AND ARE KEPT BYTE FOR BYTE IDENTICAL: one in a
 * project's `scripts/i18n/`, one in the scaffolder that generates that project.
 * (This comment is in both, which is why neither is described as "the other".)
 * The duplication is what gives the catalog a single ANSWER while it has two
 * PRODUCERS, and neither producer invokes the other:
 *
 *  1. The scaffolder's per-locale fan-out, which writes `messages/en-XA.json`
 *     when a frontend component is generated. It runs before the project has a
 *     `node_modules`, so it cannot shell out to the project's own script.
 *  2. The project's `pnpm i18n:pseudo`, which regenerates the same file from
 *     `messages/<defaultLocale>.json`.
 *
 * Two producers that disagree by one byte make `pnpm i18n:pseudo:check` RED on a
 * freshly scaffolded project — a day-one failure for every new project. So they
 * do not merely agree by convention: they run the same bytes of the same module,
 * including `pseudoLocalizeCatalogJson`'s SERIALIZATION, which is deliberately in
 * here rather than at each call site. A byte-parity test in the scaffolder's own
 * suite fails the moment either copy is edited alone, and `pnpm
 * i18n:pseudo:check` is the runtime confirmation on every pull request.
 *
 * EDITING EITHER COPY ALONE IS A FORK. Editing a project's copy also means the
 * scaffolder keeps writing the old bytes into the next component added to it.
 *
 * Each transformation exists for one defect class, and the property tests beside
 * this file are written against those classes rather than against the output:
 *
 *  - **Accents** — unaccented text on screen is a string that never reached the
 *    catalog.
 *  - **Padding** — overflow is a fixed-width container that will break in
 *    German.
 *  - **Bracket delimiters** — a missing bracket pair is a concatenation.
 *
 * `portfolio/rules/i18n.md` §3: generate it mechanically from the default catalog,
 * and never hand-edit it.
 */

/**
 * How much longer a pseudo-localized value is than its source, as a fraction of
 * the source length.
 *
 * 35%, per `portfolio/overview/i18n.md` § "The pseudo-locale". It is a NAMED constant
 * because the length property asserts against it: a test that hardcoded `1.35`
 * would keep passing against a transform that had quietly stopped padding to the
 * documented figure.
 */
export const PSEUDO_PADDING_RATIO = 0.35;

/** The delimiters every pseudo-localized value is wrapped in. */
export const PSEUDO_OPEN_DELIMITER = '[';
/** @see PSEUDO_OPEN_DELIMITER */
export const PSEUDO_CLOSE_DELIMITER = ']';

/**
 * The padding unit, repeated and sliced to length.
 *
 * It carries a space so padding WRAPS: a single unbroken run of glyphs overflows
 * a container no real sentence would, which turns the layout signal into noise.
 * It carries no ASCII letter, so "every letter is accented" stays checkable over
 * the whole emitted value rather than over the pre-padding part of it.
 */
const PAD_UNIT = ' ·';

/**
 * The accent table: one replacement per ASCII letter, each a single code point
 * so a transformed value's code-point length equals its source's.
 *
 * The point is legibility under distortion — a reader must still recognize the
 * sentence, or an untranslated string stops standing out from a translated one.
 */
const ACCENTS: Readonly<Record<string, string>> = {
  a: 'á',
  b: 'ƀ',
  c: 'ç',
  d: 'ð',
  e: 'é',
  f: 'ƒ',
  g: 'ĝ',
  h: 'ĥ',
  i: 'î',
  j: 'ĵ',
  k: 'ķ',
  l: 'ļ',
  m: 'ɱ',
  n: 'ñ',
  o: 'ö',
  p: 'þ',
  q: 'ǫ',
  r: 'ŕ',
  s: 'š',
  t: 'ţ',
  u: 'û',
  v: 'ṽ',
  w: 'ŵ',
  x: 'ẋ',
  y: 'ý',
  z: 'ž',
  A: 'Á',
  B: 'Ɓ',
  C: 'Ç',
  D: 'Ð',
  E: 'É',
  F: 'Ƒ',
  G: 'Ĝ',
  H: 'Ĥ',
  I: 'Î',
  J: 'Ĵ',
  K: 'Ķ',
  L: 'Ļ',
  M: 'Ṁ',
  N: 'Ñ',
  O: 'Ö',
  P: 'Þ',
  Q: 'Ǫ',
  R: 'Ŕ',
  S: 'Š',
  T: 'Ţ',
  U: 'Û',
  V: 'Ṽ',
  W: 'Ŵ',
  X: 'Ẋ',
  Y: 'Ý',
  Z: 'Ž',
};

/**
 * Length in CODE POINTS, which is the counting basis every length assertion in
 * this module and its tests uses.
 *
 * `String.prototype.length` counts UTF-16 units, and the accent table is
 * deliberately all-BMP so the two agree for its output — but the SOURCE catalog
 * is authored by hand and may carry anything. Stating the basis once here is
 * what stops a ratio assertion from disagreeing with the transform about what
 * it measured.
 */
function codePointLength(value: string): number {
  return [...value].length;
}

/** One run of a value: either preserved verbatim, or text to be accented. */
interface Segment {
  readonly text: string;
  readonly preserved: boolean;
}

/**
 * Split a value into brace groups (preserved) and everything else (accented).
 *
 * A brace group is a balanced `{…}` run, and preserving it whole is what
 * satisfies all three preservation rules with one mechanism:
 *
 *  - `{name}` placeholders survive byte-identical.
 *  - ICU plural/select — `{count, plural, one {# item} other {# items}}` — is
 *    ONE balanced group, so its tokens survive byte-identical.
 *  - Paraglide inline markup `{#strong}…{/strong}` is TWO groups with plain text
 *    between them, so the tags survive and the text they wrap is still accented.
 *    That is the case a naive "skip anything in braces" pass gets wrong in the
 *    other direction.
 *
 * A `}` with no open group, and a `{` never closed, are both treated as literal
 * text and preserved respectively rather than throwing: the transform runs
 * unattended in the scaffolder, and a malformed message is the catalog's defect
 * to report, not this module's to crash on.
 *
 * KNOWN LIMIT, recorded rather than hidden: text nested INSIDE an ICU
 * plural/select sub-message is preserved along with the tokens, so it renders
 * unaccented. Reading it as "a string that never reached the catalog" is the one
 * false positive this transform can produce. The day-zero catalog contains no
 * plural, and separating a sub-message's literal text from its tokens needs a
 * real ICU parser — `portfolio/rules/i18n.md` §3's "preserve ICU plural/select
 * tokens" is satisfied either way.
 */
function segment(value: string): Segment[] {
  const segments: Segment[] = [];
  let plain = '';
  let group = '';
  let depth = 0;

  for (const char of value) {
    if (depth === 0) {
      if (char === '{') {
        if (plain.length > 0) {
          segments.push({ text: plain, preserved: false });
          plain = '';
        }
        group = char;
        depth = 1;
      } else {
        plain += char;
      }
      continue;
    }

    group += char;
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;

    if (depth === 0) {
      segments.push({ text: group, preserved: true });
      group = '';
    }
  }

  if (plain.length > 0) segments.push({ text: plain, preserved: false });
  // An unterminated group: preserve what is left rather than accenting a partial
  // placeholder into something no runtime can resolve.
  if (group.length > 0) segments.push({ text: group, preserved: true });

  return segments;
}

/** Replace every ASCII letter with its accented counterpart. */
function accent(text: string): string {
  return [...text].map((char) => ACCENTS[char] ?? char).join('');
}

/**
 * The padding appended to every value, `count` code points long.
 *
 * Deterministic by construction — the same count always yields the same string —
 * which is the property the tests assert. Note that the transform is NOT
 * idempotent and must not be made so: brackets nest and padding compounds, so
 * `f(f(x))` is longer than `f(x)` by design.
 */
function pad(count: number): string {
  if (count <= 0) return '';
  return PAD_UNIT.repeat(Math.ceil(count / codePointLength(PAD_UNIT))).slice(0, count);
}

/**
 * Pseudo-localize one catalog VALUE.
 *
 * Padding is sized from the whole source value, brace groups included, so the
 * figure is derivable from the file on disk without knowing which runs were
 * preserved.
 */
export function pseudoLocalizeValue(value: string): string {
  const body = segment(value)
    .map((part) => (part.preserved ? part.text : accent(part.text)))
    .join('');
  const padding = pad(Math.ceil(codePointLength(value) * PSEUDO_PADDING_RATIO));
  return `${PSEUDO_OPEN_DELIMITER}${body}${padding}${PSEUDO_CLOSE_DELIMITER}`;
}

/**
 * Pseudo-localize a parsed catalog.
 *
 * Key order is preserved, so the emitted file diffs against the default catalog
 * line for line. `$`-prefixed keys (`$schema`) are METADATA, not messages: both
 * key and value are copied verbatim, because the value is a URL a message-format
 * plugin resolves. A non-string value is copied verbatim too — the catalog
 * format has none, and inventing a transform for one would be inventing its
 * meaning.
 */
export function pseudoLocalizeCatalog(
  source: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    out[key] =
      key.startsWith('$') || typeof value !== 'string' ? value : pseudoLocalizeValue(value);
  }
  return out;
}

/**
 * Pseudo-localize a catalog FILE, source bytes in and emitted bytes out.
 *
 * The serialization lives here on purpose. It is the last place the scaffolder's
 * producer and the project's regeneration script could disagree, and a
 * disagreement of one byte — an indent, a trailing newline — is a red drift
 * check on a project nobody has edited yet. Two-space indent and a trailing
 * newline are also what Prettier writes, and `messages/` is NOT in the frontend
 * template's `.prettierignore`, so `format:check` reads this output too.
 */
export function pseudoLocalizeCatalogJson(sourceJson: string): string {
  const parsed = JSON.parse(sourceJson) as Record<string, unknown>;
  return `${JSON.stringify(pseudoLocalizeCatalog(parsed), null, 2)}\n`;
}
