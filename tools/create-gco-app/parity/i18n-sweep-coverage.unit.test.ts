/**
 * The pseudo-locale sweep's coverage judgement, without a browser.
 *
 * The sweep (`templates/root/e2e/i18n-sweep.e2e.test.ts`) is a Playwright spec that runs against a product's
 * stack, which devkit does not have; what it reports is decided by `uncovered`, which imports nothing. It is
 * tested here, in `parity/`, the home of a devkit test that imports a template module
 * (`scripts/template-unit-tests.ts`): a test beside the helper would ship into every product's `e2e/`.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PSEUDO_SENTINEL, pseudoLocalize } from '@galanov-and-co/i18n/build';
import { describe, expect, it } from 'vitest';

import { FRONTEND_MODE_FILE as DOCTOR_FRONTEND_MODE_FILE, frontendMode } from '../../gco-doctor/src/rules/i18n-bundle-inputs.js';
import {
  buildFrontendModeContent,
  FRONTEND_MODE_FILE as WEBSITE_FRONTEND_MODE_FILE,
  parseFrontendMode,
} from '../templates/components/website/scripts/frontend-mode.js';
import {
  englishOutsidePseudo,
  FRONTEND_MODE_FILE,
  leakedMessages,
  messagePatterns,
  servesPseudoLocales,
  sweptPages,
  uncovered,
} from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';
import type { Locus } from '../templates/root/e2e/helpers/i18n-sweep-coverage.js';

const TOKEN = '__PLACEHOLDER_SITE_DESCRIPTION__';
const meta = (value: string): Locus => ({ kind: 'meta', where: 'meta description', value });
const reported = (...loci: Locus[]): string[] => uncovered(loci, 'Demo');

describe('uncovered', () => {
  it('accepts pseudo-localized copy and the site name', () => {
    expect(reported(meta('\u2063\u2063[Ŕéåð Ðémö one]'), meta('\u2063\u2063\u200f\u202eRead \u202cDemo\u200f'), meta('Demo'))).toEqual([]);
  });

  it('accepts a description that is exactly the unreplaced scaffold token, in a meta and in the JSON-LD', () => {
    expect(reported(meta(TOKEN), { kind: 'json-ld', where: 'json-ld $.description', value: TOKEN })).toEqual([]);
  });

  it('refuses the token with any other text around it', () => {
    for (const value of [`${TOKEN} and more`, `About ${TOKEN}`, `${TOKEN}${TOKEN}`, ` ${TOKEN}`, '__placeholder_site_description__']) {
      expect(reported(meta(value)), value).toEqual([`meta description: ${JSON.stringify(value)}`]);
    }
  });

  it('refuses every other scaffold token: the exemption is the description token alone', () => {
    for (const value of ['__PLACEHOLDER_THEME_COLOR__', '__PLACEHOLDER_SITE_NAME__', '__PLACEHOLDER_DESCRIPTION__', '__PLACEHOLDER_SITE_DESCRIPTION_LONG__']) {
      expect(reported(meta(value)), value).toEqual([`meta description: ${JSON.stringify(value)}`]);
      expect(reported({ kind: 'json-ld', where: 'json-ld $.description', value }), value).toHaveLength(1);
    }
  });

  it('writes its invisible characters as escapes: the helper ships into every product', () => {
    const helper = fileURLToPath(new URL('../templates/root/e2e/helpers/i18n-sweep-coverage.ts', import.meta.url));
    // Zero-width and joiner characters, directional marks, embeddings and isolates, the invisible operators, the
    // soft hyphen and the byte-order mark; a dash, a curly quote or an ellipsis is visible and is not one of them.
    const invisible = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u;
    for (const character of ['\u2063', '\u200f', '\u202e']) expect(invisible.test(character), character.codePointAt(0)?.toString(16)).toBe(true);
    for (const character of ['\u2014', '\u2019', '\u2026']) expect(invisible.test(character), character).toBe(false);
    expect(invisible.exec(readFileSync(helper, 'utf8'))).toBeNull();
  });

  it('refuses the token anywhere a reader sees it', () => {
    for (const kind of ['text', 'attribute', 'title'] as const) {
      expect(reported({ kind, where: kind, value: TOKEN }), kind).toHaveLength(1);
    }
  });

  it('refuses a written description the pseudo-locales hold in English: the token replaced, "translate": false kept', () => {
    const value = 'Recipes for a small kitchen.';
    expect(reported(meta(value))).toEqual([`meta description: ${JSON.stringify(value)}`]);
  });
});

describe('englishOutsidePseudo', () => {
  // The sweep's text check (galanov-and-co/gco-devkit#890). It once held its own pattern, which needed `ar-XB`'s
  // mark directly followed by an override, so a message opening with an argument read as English.
  const RLM = '\u200f';
  const RLO = '\u202e';
  const PDF = '\u202c';
  const PLURAL = '{count, plural, one {# minute} other {# minutes}}';
  const WORDS = ['minute', 'minutes', 'Read', 'more'];

  it('accepts an ar-XB plural that starts with an argument, as the transform writes it', () => {
    // The transform forces each literal run on its own, inside each branch, so no override follows the first mark.
    expect(pseudoLocalize(PLURAL, 'ar-XB')).toBe(
      `${PSEUDO_SENTINEL}${RLM}{count, plural, one {#${RLO} minute${PDF}} other {#${RLO} minutes${PDF}}}${RLM}`,
    );
    // Rendered for 8: the number isolated by the formatter, then the `other` branch's run.
    const rendered = `${PSEUDO_SENTINEL}${RLM}\u20688\u2069${RLO} minutes${PDF}${RLM}`;
    expect(englishOutsidePseudo(`Shelf ${rendered} long`, WORDS)).toEqual([]);
  });

  it('accepts an ar-XB message with several literal runs around an argument', () => {
    const rendered = `${PSEUDO_SENTINEL}${RLM}${RLO}Read ${PDF}Demo${RLO} more${PDF}${RLM}`;
    expect(englishOutsidePseudo(rendered, WORDS)).toEqual([]);
  });

  it('accepts en-XA brackets, a message nested through an argument included', () => {
    const inner = pseudoLocalize('Read more', 'en-XA');
    expect(englishOutsidePseudo(`${PSEUDO_SENTINEL}[ţĥé ${inner} one]`, WORDS)).toEqual([]);
  });

  it('still reports an English word outside every run, beside an ar-XB and an en-XA run', () => {
    const arXB = `${PSEUDO_SENTINEL}${RLM}\u20688\u2069${RLO} minutes${PDF}${RLM}`;
    const enXA = pseudoLocalize('Read', 'en-XA');
    expect(englishOutsidePseudo(`${arXB} ${enXA} Read more`, WORDS)).toEqual(['Read', 'more']);
    expect(englishOutsidePseudo(`${arXB} minutes`, WORDS)).toEqual(['minutes']);
  });

  it('reports English after an unclosed ar-XB run', () => {
    expect(englishOutsidePseudo(`${PSEUDO_SENTINEL}${RLM}${RLO} minutes${PDF}`, WORDS)).toEqual(['minutes']);
  });
});

// Copy under another language's `lang` is skipped by the coverage judgement and the English-word check; a text node
// that is, whole, a catalog message is still reported there (galanov-and-co/gco-devkit#1055).
describe('leakedMessages', () => {
  const leaked = (catalog: Record<string, unknown>, ...texts: string[]): string[] => leakedMessages(texts, messagePatterns(catalog));

  it('reports a text node that is a whole message, white space collapsed', () => {
    expect(leaked({ 'web.read': 'Read tonight' }, 'Read tonight', '\n  Read\n tonight  ')).toEqual(['Read tonight', 'Read tonight']);
  });

  it('passes content in which no text node is, whole, a message\u2019s text', () => {
    expect(leaked({ 'web.read': 'Read tonight' }, 'They read tonight by the fire.', 'Read tonight!', 'Read')).toEqual([]);
  });

  it('anchors a pattern at both ends of the text node', () => {
    expect(leaked({ 'web.read': 'Read tonight' }, 'Then Read tonight', 'Read tonight then')).toEqual([]);
  });

  it('reports content whose text node is, whole, a message\u2019s text: the false reds it cannot tell apart', () => {
    expect(leaked({ 'web.back': 'Back' }, 'Back', ' they went home.')).toEqual(['Back']);
    expect(leaked({ 'web.keep': ['Keep ', ['name']] }, 'Keep the porridge warm, said Mother Bear.')).toHaveLength(1);
  });

  it('matches a simple argument as any non-empty run, the isolates `t` adds included', () => {
    const catalog = { 'api.greeting': ['Hello, ', ['name'], '!'] };
    expect(leaked(catalog, 'Hello, \u2068Ada\u2069!', 'Hello, Ada Lovelace!')).toHaveLength(2);
    expect(leaked(catalog, 'Hello, !', 'Hello, Ada')).toEqual([]);
  });

  it('matches each branch of a plural, its count any run and an exact branch literal', () => {
    const catalog = { 'web.minutes': [['count', 2, { '=0': 'No time at all', one: [0, ' minute'], other: [0, ' minutes'] }]] };
    expect(leaked(catalog, '5 minutes', '\u20681\u2069 minute', 'No time at all')).toHaveLength(3);
    expect(leaked(catalog, 'They waited 5 minutes or so.', 'minutes')).toEqual([]);
  });

  it('matches each branch of a select, an argument inside a branch included', () => {
    const catalog = { 'web.ready': [['who', 1, { one: 'She is ready', other: [['names'], ' are ready'] }]] };
    expect(leaked(catalog, 'She is ready', 'Ada and Bo are ready')).toHaveLength(2);
    expect(leaked(catalog, 'She is ready now.')).toEqual([]);
  });

  it('matches a formatted number, date or time as any non-empty run', () => {
    expect(leaked({ 'web.due': ['Due ', ['day', 5, 'short']] }, 'Due 5 May', 'Due')).toEqual(['Due 5 May']);
  });

  it('reads a message\u2019s text literally: a pattern character in it is escaped', () => {
    expect(leaked({ 'web.price': 'Total (incl. tax)?' }, 'Total (incl. tax)?', 'Total incl. tax')).toEqual(['Total (incl. tax)?']);
  });

  it('gives no pattern to a message with a tag, nor to a rendering without a letter', () => {
    expect(
      messagePatterns({
        tagged: [['b', 'Bold'], ' text'],
        bare: [['site']],
        count: [['n', 2, { other: [0] }]],
        mark: ' \u00b7 ',
      }),
    ).toEqual([]);
  });
});

describe('sweptPages', () => {
  const web = { name: 'web', dir: 'website/web' };
  const docs = { name: 'docs', dir: 'website/docs' };

  it('lists every route of every website the manifest lists', () => {
    const routes: Record<string, string[]> = { web: ['', 'about/'], docs: [''] };
    expect(sweptPages([web, docs], (website) => routes[website.name] ?? [])).toEqual([
      { website: web, route: '' },
      { website: web, route: 'about/' },
      { website: docs, route: '' },
    ]);
  });

  it('fails when the manifest lists a website and the sweep finds no page of it', () => {
    expect(() => sweptPages([web], () => [])).toThrow(
      'the manifest lists website "web", and the sweep found no page under website/web/src/pages/[locale]/',
    );
  });

  it('fails on the website without a page, though another has pages', () => {
    expect(() => sweptPages([web, docs], (website) => (website === web ? [''] : []))).toThrow(
      'the manifest lists website "docs", and the sweep found no page under website/docs/src/pages/[locale]/',
    );
  });

  it('visits nothing, and fails nothing, when the manifest lists no website', () => {
    expect(sweptPages([], () => [''])).toEqual([]);
  });
});

// The sweep reads a website's mode from the line `pnpm mode:static` / `pnpm mode:ssr` write. It cannot import the
// website's own parser (the path differs per product), so these hold its reading to that parser's.
describe('servesPseudoLocales', () => {
  const STATIC = "export { modeConfig } from './modes/static.ts';\n";
  const SSR = "export { modeConfig } from './modes/ssr-workers.ts';\n";

  it('reads the file the website reads its mode from', () => {
    expect(FRONTEND_MODE_FILE).toBe(WEBSITE_FRONTEND_MODE_FILE);
  });

  it('holds a static website to the sweep and an SSR one to the 404 check, as the website itself reads each line', () => {
    expect(parseFrontendMode(STATIC)).toBe('static');
    expect(servesPseudoLocales(STATIC)).toBe(true);
    expect(parseFrontendMode(SSR)).toBe('ssr');
    expect(servesPseudoLocales(SSR)).toBe(false);
  });

  it('sweeps the website a scaffold starts with', () => {
    const scaffolded = readFileSync(fileURLToPath(new URL(`../templates/components/website/${FRONTEND_MODE_FILE}`, import.meta.url)), 'utf8');
    expect(parseFrontendMode(scaffolded)).toBe('static');
    expect(servesPseudoLocales(scaffolded)).toBe(true);
  });

  // gco-doctor's i18n rule reads the same file to decide whether a website needs the bundle-input gate.
  it("reads each line the switch writes as the website and gco-doctor's i18n rule read it", () => {
    expect(DOCTOR_FRONTEND_MODE_FILE).toBe(WEBSITE_FRONTEND_MODE_FILE);
    for (const mode of ['static', 'ssr'] as const) {
      const line = buildFrontendModeContent(mode);
      expect(parseFrontendMode(line)).toBe(mode);
      expect(frontendMode(line)).toBe(mode);
      expect(servesPseudoLocales(line)).toBe(mode === 'static');
    }
  });

  it('fails, as the website does, on a line that names neither mode', () => {
    const neither = "export { modeConfig } from './modes/other.ts';\n";
    expect(() => parseFrontendMode(neither)).toThrow();
    expect(() => servesPseudoLocales(neither)).toThrow(`${FRONTEND_MODE_FILE} names neither mode`);
  });
});
