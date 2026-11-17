/**
 * Native text per registry language (phase-12-drill.md step 2, Design "Accepted GlotLID labels"): up to 200 sentences
 * of 30–300 code points from the lead sections of random main-namespace Wikipedia articles, at most 5 per article,
 * through the MediaWiki API's plain-text extracts. FLORES+ is gated behind dataset terms, so every language uses Wikipedia (decisions.md
 * PD-49). Each page's title and revision id is kept, so the text is reproducible from the saved JSON though the draw
 * is random.
 *
 * A language whose edition has another code, or is written in a script the wiki converts to, is listed in `EDITIONS`;
 * text read through a `variant` is the wiki's machine conversion, not native-written. A language with no open edition
 * reads Wikimedia Incubator's test Wikipedia (`Wp/<code>/`), drawn in a seeded order; one with neither has no text.
 *
 * `pnpm exec tsx drill/native-text.ts <out.json> [code…]` writes every language's text, or the codes named.
 */
import { LANGUAGES } from '@galanov-and-co/i18n/registry';
import { writeFileSync } from 'node:fs';


export const SENTENCES = 200;
const PER_ARTICLE = 5;
const MIN = 30;
const MAX = 300;
const TRIES = 60;
const PARALLEL = 6;
const USER_AGENT = 'gco-i18n-drill/0.1 (https://github.com/galanov-and-co/gco-devkit; phase-12 native text)';

export interface Edition {
  /** The wiki: `<edition>.wikipedia.org`, or the Incubator prefix `Wp/<edition>/`. */
  readonly edition: string;
  readonly variant?: string;
  readonly incubator?: true;
  /** The edition is written in another variety than the language's own (step 3's ruling: `nah` is generic Nahuatl). */
  readonly otherVariety?: true;
}

/** Every language whose source is not `<base subtag>.wikipedia.org` as written. */
export const EDITIONS: Readonly<Record<string, Edition | null>> = {
  'zh-Hans': { edition: 'zh', variant: 'zh-hans' },
  'zh-Hant': { edition: 'zh', variant: 'zh-hant' },
  'yue-Hant': { edition: 'zh-yue' },
  'pt-PT': { edition: 'pt' },
  sr: { edition: 'sr', variant: 'sr-ec' },
  'sr-Latn': { edition: 'sr', variant: 'sr-el' },
  uz: { edition: 'uz', variant: 'uz-latn' },
  'uz-Cyrl': { edition: 'uz', variant: 'uz-cyrl' },
  'pa-Arab': { edition: 'pnb' },
  nb: { edition: 'no' },
  fil: { edition: 'tl' },
  kmr: { edition: 'ku', variant: 'ku-latn' },
  'crh-Latn': { edition: 'crh', variant: 'crh-latn' },
  'kaa-Latn': { edition: 'kaa' },
  'mni-Mtei': { edition: 'mni' },
  bho: { edition: 'bh' },
  bua: { edition: 'bxr' },
  ak: { edition: 'tw' },
  kok: { edition: 'gom', variant: 'gom-deva' },
  kk: { edition: 'kk', variant: 'kk-cyrl' },
  tt: { edition: 'tt', variant: 'tt-cyrl' },
  ug: { edition: 'ug', variant: 'ug-arab' },
  iu: { edition: 'iu', variant: 'ike-cans' },
  ks: { edition: 'ks', variant: 'ks-arab' },
  tg: { edition: 'tg', variant: 'tg-cyrl' },
  nhe: { edition: 'nah', otherVariety: true },
  // No open Wikipedia: Incubator's test Wikipedias. `hmn`'s seed label is White Hmong's (`mww_Latn`).
  crs: { edition: 'crs', incubator: true },
  hmn: { edition: 'mww', incubator: true },
  kea: { edition: 'kea', incubator: true },
  lus: { edition: 'lus', incubator: true },
  mh: { edition: 'mh', incubator: true },
  // Closed with no articles, and one Incubator page.
  kl: null,
};

/** The languages with no native text in their own variety (PD-125 item 3): no edition, or one in another variety. */
export const NOT_OWN_VARIETY: readonly string[] = Object.entries(EDITIONS)
  .filter(([, e]) => e === null || e.otherVariety === true)
  .map(([code]) => code)
  .sort();

export const editionOf = (code: string): Edition | null =>
  code in EDITIONS ? (EDITIONS[code] ?? null) : { edition: code.split('-')[0] ?? code };

/** Sentence ends: Latin, CJK, Devanagari and Bengali danda, Ethiopic, Myanmar, Tibetan, Armenian, Khmer, Urdu, Arabic, Ol Chiki. */
const SPLIT = /(?<=[.!?।॥።፧፨။།։។۔؟᱾])\s+|(?<=[。！？])|\n+/u;

/** `text`'s sentences of `MIN`–`MAX` code points; a longer piece (a script without sentence marks) is cut at spaces. */
export function sentencesOf(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(SPLIT)) {
    const piece = raw.replace(/\s+/g, ' ').trim();
    if (piece === '' || piece.startsWith('==')) continue;
    const chunks: string[] = [];
    if ([...piece].length <= MAX) chunks.push(piece);
    else {
      let current = '';
      for (const word of piece.split(' ')) {
        const next = current === '' ? word : `${current} ${word}`;
        if ([...next].length > MAX && current !== '') {
          chunks.push(current);
          current = word;
        } else current = next;
      }
      if (current !== '') chunks.push(current);
    }
    for (const chunk of chunks) {
      const n = [...chunk].length;
      if (n >= MIN && n <= MAX) out.push(chunk);
    }
  }
  return out;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function api(host: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  const url = `https://${host}/w/api.php?${new URLSearchParams({ format: 'json', formatversion: '2', maxlag: '5', ...params })}`;
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
    const body = res.ok ? ((await res.json()) as Record<string, unknown>) : undefined;
    const lagged = (body?.['error'] as { code?: string } | undefined)?.code === 'maxlag';
    if (body !== undefined && !lagged) return body;
    if (attempt >= 5) throw new Error(`${host}: HTTP ${res.status}${lagged ? ' (maxlag)' : ''} after ${attempt} attempts`);
    await sleep(2000 * attempt);
  }
}

interface Page {
  readonly title: string;
  readonly revid: number | null;
  readonly extract: string;
}

const pagesOf = (body: Record<string, unknown>): Page[] =>
  ((body['query'] as { pages?: Record<string, unknown>[] } | undefined)?.pages ?? []).map((p) => ({
    title: String(p['title']),
    revid: ((p['revisions'] as { revid?: number }[] | undefined)?.[0]?.revid ?? null),
    extract: typeof p['extract'] === 'string' ? p['extract'] : '',
  }));

/** mulberry32: a seeded uniform draw, so Incubator's page order is repeatable. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface NativeText {
  readonly code: string;
  readonly source: string | null;
  readonly variant: string | null;
  readonly pages: readonly { readonly title: string; readonly revid: number | null; readonly sentences: number }[];
  readonly sentences: readonly string[];
  readonly error?: string;
}

/** Lead sections: TextExtracts returns one whole-article extract per call, but up to 20 leads. */
const EXTRACT = { prop: 'extracts|revisions', rvprop: 'ids', explaintext: '1', exintro: '1', exlimit: '20' };

async function fetchLanguage(code: string): Promise<NativeText> {
  const edition = editionOf(code);
  if (edition === null) return { code, source: null, variant: null, pages: [], sentences: [] };
  const host = edition.incubator === true ? 'incubator.wikimedia.org' : `${edition.edition}.wikipedia.org`;
  const source = edition.incubator === true ? `https://${host} Wp/${edition.edition}/` : `https://${host}`;
  const variant = edition.variant ?? null;
  const sentences: string[] = [];
  const pages: { title: string; revid: number | null; sentences: number }[] = [];
  const seen = new Set<string>();
  const seenPages = new Set<string>();
  const take = (page: Page): void => {
    if (seenPages.has(page.title) || sentences.length >= SENTENCES) return;
    seenPages.add(page.title);
    let got = 0;
    for (const s of sentencesOf(page.extract)) {
      if (got >= PER_ARTICLE || sentences.length >= SENTENCES) break;
      if (seen.has(s)) continue;
      seen.add(s);
      sentences.push(s);
      got += 1;
    }
    if (got > 0) pages.push({ title: page.title, revid: page.revid, sentences: got });
  };
  const extra: Record<string, string> = variant === null ? {} : { variant };
  try {
    if (edition.incubator === true) {
      const titles: string[] = [];
      let from: Record<string, string> = {};
      for (;;) {
        const body = await api(host, { action: 'query', list: 'allpages', apprefix: `Wp/${edition.edition}/`, apnamespace: '0', apfilterredir: 'nonredirects', aplimit: '500', ...from });
        titles.push(...((body['query'] as { allpages: { title: string }[] }).allpages.map((p) => p.title)));
        const next = (body['continue'] as Record<string, string> | undefined)?.['apcontinue'];
        if (next === undefined) break;
        from = { apcontinue: next };
      }
      const random = seeded(titles.length);
      const order = titles.map((t) => [random(), t] as const).sort((a, b) => a[0] - b[0]).map(([, t]) => t);
      for (let i = 0; i < order.length && sentences.length < SENTENCES; i += 20) {
        const body = await api(host, { action: 'query', titles: order.slice(i, i + 20).join('|'), ...EXTRACT });
        for (const page of pagesOf(body)) take(page);
        await sleep(300);
      }
    } else {
      for (let tries = 0; tries < TRIES && sentences.length < SENTENCES; tries += 1) {
        const body = await api(host, { action: 'query', generator: 'random', grnnamespace: '0', grnlimit: '20', ...EXTRACT, ...extra });
        for (const page of pagesOf(body)) take(page);
        await sleep(300);
      }
    }
  } catch (error) {
    return { code, source, variant, pages, sentences, error: (error as Error).message };
  }
  return { code, source, variant, pages, sentences };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [out, ...only] = process.argv.slice(2);
  if (out === undefined) throw new Error('usage: tsx drill/native-text.ts <out.json> [code…]');
  const codes = only.length > 0 ? only : LANGUAGES.map((l) => l.code);
  const results: NativeText[] = [];
  const queue = [...codes];
  const startedAt = new Date().toISOString();
  await Promise.all(
    Array.from({ length: PARALLEL }, async () => {
      for (let code = queue.shift(); code !== undefined; code = queue.shift()) {
        const text = await fetchLanguage(code);
        results.push(text);
        process.stderr.write(`${code} ${text.sentences.length} sentences, ${text.pages.length} pages${text.error === undefined ? '' : ` ERROR ${text.error}`}\n`);
      }
    }),
  );
  results.sort((a, b) => codes.indexOf(a.code) - codes.indexOf(b.code));
  writeFileSync(out, `${JSON.stringify({ startedAt, finishedAt: new Date().toISOString(), userAgent: USER_AGENT, languages: results }, null, 1)}\n`);
}
