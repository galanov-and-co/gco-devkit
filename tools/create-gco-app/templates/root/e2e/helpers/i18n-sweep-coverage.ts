/**
 * The pseudo-locale sweep's coverage judgement (`i18n-sweep.e2e.test.ts`): which of the strings read from a page
 * are not pseudo-localized. It imports nothing, so it can be tested without a browser.
 */

export interface Locus {
  readonly kind: 'text' | 'attribute' | 'title' | 'meta' | 'json-ld';
  readonly where: string;
  readonly value: string;
}

/**
 * The innermost pseudo-localized message, so that a message nested in another, through an argument, is removed
 * first: `en-XA`'s sentinel and bracket pair, or `ar-XB`'s sentinel and right-to-left marks, around everything the
 * message rendered, its arguments included.
 */
const INNERMOST_RUN =
  /\u2063\u2063(?:\[(?:(?!\u2063\u2063)[^\]])*\]|\u200f(?:(?!\u2063\u2063)[^\u200f])*\u200f)/gu;

/**
 * `text` with every pseudo-localized message replaced by a space, innermost first, and how many there were. The
 * grammar is the one `pseudoLocalize` (`@galanov-and-co/i18n/build`) emits: `ar-XB` forces each literal run right to
 * left on its own, so a message that opens with an argument (`{count, plural, …}`) has no override after its first
 * mark, and only the marks bound the message.
 */
export function withoutPseudoRuns(text: string): { rest: string; runs: number } {
  let rest = text;
  let runs = 0;
  for (let before = ''; before !== rest;) {
    before = rest;
    rest = rest.replace(INNERMOST_RUN, () => {
      runs += 1;
      return ' ';
    });
  }
  return { rest, runs };
}

/** The English catalog words `text` shows outside every pseudo-localized message. */
export function englishOutsidePseudo(text: string, words: readonly string[]): string[] {
  const { rest } = withoutPseudoRuns(text);
  return words.filter((word) => new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, 'u').test(rest));
}

/**
 * A meta or JSON-LD value that is exactly the unreplaced description token: copy nobody has written yet. Its
 * key is `"translate": false` in `i18n/en.json`, so the pseudo-locales hold the token as it stands, and
 * `gco-doctor` is the gate that reports it. Once it is replaced, the copy must be pseudo-localized like any
 * other; no other scaffold token is excused.
 */
const UNWRITTEN = '__PLACEHOLDER_SITE_DESCRIPTION__';
const unwritten = (locus: Locus): boolean =>
  (locus.kind === 'meta' || locus.kind === 'json-ld') && locus.value === UNWRITTEN;

/**
 * The loci with a letter left once every pseudo-localized run and the site name are removed, the unwritten
 * description aside.
 */
export function uncovered(loci: readonly Locus[], siteName: string): string[] {
  const name = new RegExp(
    `(?<!\\p{L})${siteName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L})`,
    'gu',
  );
  return loci.flatMap((locus) => {
    if (unwritten(locus)) return [];
    const rest = withoutPseudoRuns(locus.value).rest.replace(name, ' ');
    return /\p{L}/u.test(rest) ? [`${locus.where}: ${JSON.stringify(locus.value)}`] : [];
  });
}

/** `text` with each run of white space one space, trimmed: how a text node and a message are compared. */
const collapsed = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** Stands for a value while a message's pattern is built; never in a catalog's text. */
const ARGUMENT = '\u0000';

/**
 * In a compiled message (`@galanov-and-co/i18n`'s form) `0` is a plural's count, `["name"]` an argument,
 * `["name", 1 | 2 | 3, branches]` a select, plural or selectordinal, and `["name", 4 | 5 | 6, …]` a number, date or
 * time; any other list is a tag. A message, and a branch, is a string, `0` or a list of nodes.
 */
const POUND = 0;
const FIRST_FORMAT_TYPE = 4;

/** Every text a message or branch renders, a value as `ARGUMENT`; `undefined` when it renders a tag. */
function renderings(body: unknown): string[] | undefined {
  let texts = [''];
  for (const node of Array.isArray(body) ? (body as unknown[]) : [body]) {
    const options = nodeRenderings(node);
    if (options === undefined) return undefined;
    texts = texts.flatMap((text) => options.map((option) => text + option));
  }
  return texts;
}

/** Every text one node of a message renders, as `renderings`. */
function nodeRenderings(node: unknown): string[] | undefined {
  if (typeof node === 'string') return [node];
  if (node === POUND) return [ARGUMENT];
  if (!Array.isArray(node) || typeof node[0] !== 'string') return undefined;
  const type: unknown = node[1];
  if (node.length === 1 || (typeof type === 'number' && type >= FIRST_FORMAT_TYPE))
    return [ARGUMENT];
  const branches: unknown = node[2];
  if (
    typeof type !== 'number' ||
    type === POUND ||
    branches === null ||
    typeof branches !== 'object'
  )
    return undefined;
  const texts: string[] = [];
  for (const branch of Object.values(branches)) {
    const options = renderings(branch);
    if (options === undefined) return undefined;
    texts.push(...options);
  }
  return texts;
}

/**
 * Each compiled message as the patterns a whole text node must match, one per text it can render: its literal
 * text, white space collapsed, with each value (an argument, a plural's `#`, a formatted number or date) any
 * non-empty run, and a select or plural branch each a pattern of its own. A message with a tag has none, since it
 * renders as more than one text node, nor has a rendering without a letter, so neither is recognised
 * (`leakedMessages`).
 */
export function messagePatterns(catalog: Readonly<Record<string, unknown>>): RegExp[] {
  const sources = new Set<string>();
  for (const message of Object.values(catalog)) {
    for (const text of renderings(message) ?? []) {
      const literal = collapsed(text);
      if (!/\p{L}/u.test(literal.replaceAll(ARGUMENT, ''))) continue;
      sources.add(
        literal
          .split(ARGUMENT)
          .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
          .join('.+?'),
      );
    }
  }
  return [...sources].map((source) => new RegExp(`^${source}$`, 'u'));
}

/**
 * The texts that are, whole, a source catalog message (`messagePatterns`): copy shown under another language's
 * `lang`, which the coverage judgement and the English-word check skip. Content in its own language passes when
 * no text node of it is, whole, a message's text. Two kinds of content are reported all the same: a word or
 * phrase that inline markup sets apart (`<em>Back</em> they went`) when it is a message's whole text, and a line
 * that begins and ends with the fixed text of a message with a value (`Hello, {name}!` matches "Hello, moon and
 * stars!", and `Keep {name}` any line that begins "Keep ").
 */
export function leakedMessages(texts: readonly string[], patterns: readonly RegExp[]): string[] {
  return texts.map(collapsed).filter((text) => patterns.some((pattern) => pattern.test(text)));
}

/** A page the sweep visits: a website's route, relative to `/<locale>/`. */
export interface SweptPage<W> {
  readonly website: W;
  readonly route: string;
}

/**
 * The pages the sweep visits: every route of every website the manifest lists. A website with no route fails the
 * sweep, naming it, and so does a manifest that lists a website while the sweep has no page to visit: a sweep that
 * visits nothing has tested nothing.
 */
export function sweptPages<W extends { readonly name: string; readonly dir: string }>(
  websites: readonly W[],
  routesOf: (website: W) => readonly string[],
): SweptPage<W>[] {
  return websites.flatMap((website) => {
    const routes = routesOf(website);
    if (routes.length === 0) {
      throw new Error(
        `the manifest lists website "${website.name}", and the sweep found no page under ${website.dir}/src/pages/[locale]/`,
      );
    }
    return routes.map((route) => ({ website, route }));
  });
}

/**
 * The file that names a website's mode, relative to the website: the one-line re-export `pnpm mode:static` and
 * `pnpm mode:ssr` write. The website reads its mode from the same line (`scripts/frontend-mode.ts`).
 */
export const FRONTEND_MODE_FILE = 'src/config/frontend-mode.ts';

/**
 * Why the pseudo-locale sweep skips a website whose `FRONTEND_MODE_FILE` holds `source`, or `undefined` when it
 * visits it. A static website serves both pseudo-locales outside production. An SSR website serves neither, in any
 * environment: its server reads each catalog through `ASSETS`, and `gco-i18n sync`'s `public/.assetsignore` keeps the
 * pseudo-locale catalogs out of it, so their routes answer 404. A line that names neither mode fails, as it does in
 * the website, rather than skipping or visiting by default.
 */
export function pseudoSweepSkip(source: string): string | undefined {
  if (source.includes('./modes/static.ts')) return undefined;
  if (source.includes('./modes/ssr-workers.ts')) {
    return 'SSR mode serves no pseudo-locale: public/.assetsignore keeps their catalogs out of ASSETS';
  }
  throw new Error(
    `${FRONTEND_MODE_FILE} names neither mode: it re-exports neither './modes/static.ts' nor './modes/ssr-workers.ts'. ` +
      `\`pnpm mode:static\` / \`pnpm mode:ssr\` write it. Got: ${JSON.stringify(source.trim())}`,
  );
}
