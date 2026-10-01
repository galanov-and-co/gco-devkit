/**
 * The pseudo-locale leak sweep — the DRIVER half.
 *
 * Turns a built `dist/` tree into the plain data `./leak-sweep.ts` decides over.
 * Everything here is extraction; nothing here decides whether a reference is a
 * leak.
 *
 * ## A real parser, not a regex over markup
 *
 * `jsdom` parses the HTML and the XML, the same parser `scripts/seo/` already
 * validates with. The point is not tidiness. A regex finds the shapes its author
 * thought of — `hreflang="en-XA"`, `<loc>…/en-XA/</loc>` — and this sweep exists
 * for the surface nobody anticipated: an `og:locale:alternate` in the Open Graph
 * `language_TERRITORY` spelling, a `lang` on some future island's wrapper, a
 * JSON-LD `inLanguage` three objects deep. Walking every element, every
 * attribute and every text node finds those because it does not know what it is
 * looking for.
 *
 * ## What is IN scope, and what is deliberately not
 *
 * IN: every text document a reader, crawler or operating system consumes —
 * `.html`, `.xml` (the sitemaps), `.txt` (`robots.txt`), `.webmanifest` and
 * `.json`.
 *
 * IN, on the content dimension: the locale TAG only. Pseudo-localized STRINGS
 * are not matched — a real `en-XA` catalog value pasted into `dist/en/index.html`
 * sweeps clean here by design, and that defect class belongs to the
 * string-coverage sweep (plan Phase 5). See `./leak-sweep.ts`.
 *
 * OUT: everything else — which in a real `dist/` is images, fonts and compiled
 * assets. Two of those are worth naming rather than leaving to the extension
 * list. **Compiled CSS** is build output and no crawler reads a locale out of
 * it. And **compiled JavaScript**, which is the exclusion with teeth: Paraglide compiles every locale's variant of
 * a message into one module selected at runtime, so `_astro/*.js` necessarily
 * carries the pseudo tag and the pseudo strings on any declaring project —
 * measured, not assumed: on a `['en','de','en-XA']` scaffold the tag appears in
 * three chunks and in exactly one HTML file. That cost is a recorded known cliff
 * (`portfolio/overview/i18n.md`), not a leak this sweep can act on, and including the
 * bundles would make the gate permanently red on day zero. The same reasoning
 * carries INSIDE a document: the text of an executable `<script>` is compiled
 * output. A `<script type="application/ld+json">` is data, is parsed as JSON, and
 * is fully in scope.
 */

import { createComparator, toLocaleTag } from '@galanov-and-co/i18n';
import { JSDOM } from 'jsdom';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import type { LocaleReference, SweptDocument, TransformEvidence } from './leak-sweep.ts';
import { namesPseudoTag } from './leak-sweep.ts';

/** Extensions the sweep reads, and how each is parsed. */
const DOCUMENT_KINDS: Readonly<Record<string, SweptDocument['kind']>> = {
  '.html': 'html',
  '.htm': 'html',
  '.xml': 'xml',
  '.txt': 'text',
  '.webmanifest': 'text',
  '.json': 'text',
};

/**
 * Script types whose text is DATA and is swept.
 *
 * Anything else — including a `<script>` with no `type`, which is JavaScript by
 * default — is compiled output and is skipped for the reason the module docblock
 * gives.
 */
const DATA_SCRIPT_TYPES = new Set(['application/ld+json', 'application/json', 'importmap']);

/** A document read off disk, before parsing. */
interface RawDocument {
  file: string;
  kind: SweptDocument['kind'];
  content: string;
}

/**
 * Orders directory entries. The locale is stated, never the runtime's, so two hosts
 * walk `dist/` in one order (`portfolio/rules/i18n.md` §4).
 */
const compareEntryNames = createComparator(toLocaleTag('en'));

/** Every file in `dist/` the sweep reads, depth-first, in a stable order. */
async function collectDocuments(distDir: string): Promise<RawDocument[]> {
  const documents: RawDocument[] = [];

  async function walk(dir: string): Promise<void> {
    // A missing `dist/` is 0 documents, not a crash: the sweep's own positive
    // precondition already fails an empty set with "build first", and it says so
    // more usefully than an ENOENT would.
    let listing;
    try {
      listing = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && dir === distDir) return;
      throw error;
    }
    const entries = listing.sort((left, right) => compareEntryNames(left.name, right.name));
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      const kind = DOCUMENT_KINDS[path.extname(entry.name).toLowerCase()];
      if (kind === undefined) continue;
      documents.push({
        file: path.relative(distDir, absolute).split(path.sep).join('/'),
        kind,
        content: await readFile(absolute, 'utf-8'),
      });
    }
  }

  await walk(distDir);
  return documents;
}

/**
 * The route a dist file is served at, with a trailing slash for a page.
 *
 * `en-XA/index.html` → `/en-XA/`; `en/guide/index.html` → `/en/guide/`;
 * `robots.txt` → `/robots.txt`; and on a project with two or more frontends,
 * `main/en-XA/index.html` → `/main/en-XA/`.
 *
 * That last case is not a special case, and understanding why is the whole
 * reason self-reference can be tested by EQUALITY. Astro's `base` and `outDir`
 * move in lockstep (`astro.config.ts`): a sole frontend gets `base: '/'` +
 * `outDir: 'dist/'`, and two or more get `base: '/<name>'` +
 * `outDir: 'dist/<name>/'`. So the serving prefix is a real directory inside
 * `dist/` as well as a prefix on the emitted URL, and a dist-relative path is
 * already the served path.
 *
 * This is the route as SERVED, derived from the file's own position, so it is
 * independent of anything the document claims about itself.
 */
export function routeForFile(file: string): string {
  const segments = file.split('/');
  const last = segments[segments.length - 1] ?? '';
  if (last === 'index.html' || last === 'index.htm') {
    return `/${segments.slice(0, -1).join('/')}${segments.length > 1 ? '/' : ''}`;
  }
  return `/${file}`;
}

/**
 * Is this document the pseudo-locale's own? Decided by its route, not its content.
 *
 * The locale is the first segment AFTER the Astro `base`, not the first segment
 * of the path. On a project with two or more frontends the emitted path is
 * `main/en-XA/index.html`, and reading segment 0 finds `main` — so every pseudo
 * document is classified non-pseudo, the positive precondition fires, and the
 * sweep fails permanently while reporting the pseudo page's own `lang` as a
 * leak. That was a real defect; `basePath` is what closes it.
 *
 * `basePath` is `COMPONENT_ROOT` from `src/i18n/component-root.ts` — `/` or `/<name>/`
 * — the same scaffolder-rendered value Astro's `base` and Wrangler's routes use.
 */
export function isPseudoRoute(file: string, pseudoTag: string, basePath: string): boolean {
  const base = basePath.replace(/^\/+|\/+$/g, '');
  const segments = file.split('/');
  // A file outside the base is not this component's route tree; classify it on
  // its own first segment rather than silently dropping one.
  if (base !== '' && segments[0] === base) segments.shift();
  return (segments[0] ?? '').toLowerCase() === pseudoTag.toLowerCase();
}

/** A locator a reader can find the element by: `meta[property="og:locale"] (#2)`. */
function describeElement(element: Element, ordinal: number): string {
  const tag = element.nodeName.toLowerCase();
  for (const attribute of ['property', 'name', 'rel', 'itemprop', 'id']) {
    const value = element.getAttribute(attribute);
    if (value !== null && value !== '') return `${tag}[${attribute}="${value}"] (#${ordinal})`;
  }
  return `${tag} (#${ordinal})`;
}

/**
 * Is this element an alternate/discovery declaration?
 *
 * `hreflang` anywhere is the crawler-facing alternate surface, whatever element
 * carries it — a `<link>` in a page, an `<a>`, a sitemap's `xhtml:link`. The
 * whole element counts, not just the `hreflang` attribute: a
 * `<link rel="alternate" hreflang="en" href="/en-XA/">` leaks through its `href`.
 */
function isAlternateElement(element: Element): boolean {
  if (element.hasAttribute('hreflang')) return true;
  const property = element.getAttribute('property') ?? element.getAttribute('name');
  return property === 'og:locale:alternate';
}

/** Walk a parsed JSON value, reporting every string leaf that names the tag. */
function jsonReferences(
  value: unknown,
  pointer: string,
  pseudoTag: string,
  emit: (pointer: string, value: string) => void,
): void {
  if (typeof value === 'string') {
    if (namesPseudoTag(value, pseudoTag)) emit(pointer, value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      jsonReferences(item, `${pointer}[${index}]`, pseudoTag, emit);
    });
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      jsonReferences(item, `${pointer}.${key}`, pseudoTag, emit);
    }
  }
}

/** What one parsed document yielded. */
interface Extraction {
  references: LocaleReference[];
  /** Every rendered string in the document — text and attribute values alike. */
  searchText: string;
  /** The `content` of every `<meta name="robots">`, in document order. */
  robots: string[];
  /** The origin of `<link rel="canonical">`, when the document declares one. */
  canonicalOrigin?: string;
}

/** Extract from a markup document (HTML or XML) with a real parser. */
function extractMarkup(raw: RawDocument, pseudoTag: string): Extraction {
  const dom = new JSDOM(raw.content, {
    contentType: raw.kind === 'xml' ? 'text/xml' : 'text/html',
  });
  const document = dom.window.document;
  const references: LocaleReference[] = [];
  const searchParts: string[] = [];
  const robots: string[] = [];
  let canonicalOrigin: string | undefined;
  const ordinals = new Map<string, number>();

  for (const element of Array.from(document.querySelectorAll('*'))) {
    const tag = element.nodeName.toLowerCase();
    const ordinal = (ordinals.get(tag) ?? 0) + 1;
    ordinals.set(tag, ordinal);
    const surface = isAlternateElement(element) ? 'alternate' : 'document';
    const locator = describeElement(element, ordinal);

    if (tag === 'meta' && (element.getAttribute('name') ?? '').toLowerCase() === 'robots') {
      robots.push(element.getAttribute('content') ?? '');
    }

    // The document's own origin, for the self-reference check. Taken from the
    // canonical because that is the page's declared identity; a document without
    // one cannot vouch for an absolute link, and `isSelfReference` fails closed.
    if (tag === 'link' && (element.getAttribute('rel') ?? '').toLowerCase() === 'canonical') {
      try {
        canonicalOrigin ??= new URL(element.getAttribute('href') ?? '').origin;
      } catch {
        // A malformed canonical leaves the origin unknown, which is fail-closed.
      }
    }

    for (const attribute of Array.from(element.attributes)) {
      searchParts.push(attribute.value);
      if (!namesPseudoTag(attribute.value, pseudoTag)) continue;
      references.push({
        file: raw.file,
        element: locator,
        attribute: attribute.name,
        value: attribute.value,
        surface,
      });
    }

    if (tag === 'script') {
      const type = (element.getAttribute('type') ?? '').toLowerCase();
      // Executable script content is compiled output — see the module docblock.
      if (!DATA_SCRIPT_TYPES.has(type)) continue;
      const text = element.textContent ?? '';
      searchParts.push(text);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Unparseable data script: fall back to the raw text so a leak in it is
        // still reported, rather than skipped because the JSON was malformed.
        if (namesPseudoTag(text, pseudoTag)) {
          references.push({
            file: raw.file,
            element: locator,
            attribute: '#text',
            value: text,
            surface,
          });
        }
        continue;
      }
      jsonReferences(parsed, '$', pseudoTag, (pointer, value) => {
        references.push({ file: raw.file, element: locator, attribute: pointer, value, surface });
      });
      continue;
    }

    // Character data belonging to this element itself, not to its descendants:
    // otherwise every ancestor re-reports the same text.
    for (const child of Array.from(element.childNodes)) {
      if (child.nodeType !== 3) continue;
      const text = child.textContent ?? '';
      searchParts.push(text);
      if (!namesPseudoTag(text, pseudoTag)) continue;
      references.push({
        file: raw.file,
        element: locator,
        attribute: '#text',
        value: text.trim(),
        surface,
      });
    }
  }

  return {
    references,
    searchText: searchParts.join('\n'),
    robots,
    ...(canonicalOrigin === undefined ? {} : { canonicalOrigin }),
  };
}

/** Extract from a plain-text document — `robots.txt`, a web manifest, a JSON file. */
function extractText(raw: RawDocument, pseudoTag: string): Extraction {
  const references: LocaleReference[] = [];
  raw.content.split('\n').forEach((line, index) => {
    if (!namesPseudoTag(line, pseudoTag)) return;
    references.push({
      file: raw.file,
      element: `#document (line ${index + 1})`,
      attribute: '#text',
      value: line.trim(),
      surface: 'document',
    });
  });
  return { references, searchText: raw.content, robots: [] };
}

/** A swept document plus the text a catalog value is looked for in. */
interface ScannedDocument {
  document: SweptDocument;
  searchText: string;
}

/** Parse every document under `dist/`. */
export async function scanDist(
  distDir: string,
  pseudoTag: string,
  basePath: string,
): Promise<readonly ScannedDocument[]> {
  const raws = await collectDocuments(distDir);
  return raws.map((raw) => {
    const extraction =
      raw.kind === 'text' ? extractText(raw, pseudoTag) : extractMarkup(raw, pseudoTag);
    return {
      document: {
        file: raw.file,
        kind: raw.kind,
        selfPath: routeForFile(raw.file),
        isPseudo: isPseudoRoute(raw.file, pseudoTag, basePath),
        references: extraction.references,
        robots: extraction.robots,
        ...(extraction.canonicalOrigin === undefined
          ? {}
          : { canonicalOrigin: extraction.canonicalOrigin }),
      },
      searchText: extraction.searchText,
    };
  });
}

/**
 * The POSITIVE PRECONDITION's evidence, taken from the catalogs on disk.
 *
 * Deliberately not "the page looks bracketed". A key counts as transformed only
 * where its pseudo value DIFFERS from the default locale's, and counts as
 * rendered only where that transformed value appears verbatim in a pseudo
 * document. Both halves are load-bearing: a catalog replaced with an English
 * copy still renders, and every value it renders is present on the page — so a
 * presence check alone passes on exactly the build this precondition exists to
 * fail.
 *
 * Placeholder-carrying values are skipped: `{name}` is substituted at render
 * time, so the catalog value is not what reaches the page.
 */
export async function catalogEvidence(options: {
  readonly messagesDir: string;
  readonly defaultLocale: string;
  readonly pseudoLocale: string;
  readonly documents: readonly ScannedDocument[];
}): Promise<TransformEvidence> {
  const source = await readCatalog(options.messagesDir, options.defaultLocale);
  const pseudo = await readCatalog(options.messagesDir, options.pseudoLocale);

  // `$`-prefixed keys are catalog metadata (`$schema`), not messages.
  const messages = Object.entries(pseudo).filter(([key]) => !key.startsWith('$'));

  // THE SELECTION, and it is reported rather than applied silently: a value
  // carrying `{name}` is substituted at render time, so the catalog value is not
  // what reaches the page and cannot be matched against it.
  const comparable = messages.flatMap<readonly [string, string]>(([key, value]) =>
    typeof value === 'string' && !value.includes('{') ? [[key, value] as const] : [],
  );

  const transformed = comparable.filter(([key, value]) => source[key] !== value);

  const pseudoDocuments = options.documents.filter((entry) => entry.document.isPseudo);
  const renderedKeys: string[] = [];
  let foundIn: string | undefined;
  for (const [key, value] of transformed) {
    const hit = pseudoDocuments.find((entry) => entry.searchText.includes(value));
    if (hit === undefined) continue;
    renderedKeys.push(key);
    foundIn ??= hit.document.file;
  }

  return {
    catalogKeys: messages.length,
    comparableKeys: comparable.length,
    transformedKeys: transformed.length,
    renderedKeys,
    ...(foundIn === undefined ? {} : { foundIn }),
  };
}

async function readCatalog(messagesDir: string, locale: string): Promise<Record<string, unknown>> {
  const file = path.join(messagesDir, `${locale}.json`);
  try {
    return JSON.parse(await readFile(file, 'utf-8')) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `Cannot read the ${locale} catalog at ${file}: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
