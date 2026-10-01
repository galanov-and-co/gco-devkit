/**
 * The pseudo-locale STRING-COVERAGE sweep — the DRIVER half.
 *
 * Turns a built `dist/` tree into the plain data `./string-coverage.ts` decides
 * over. Everything here is extraction and selector matching; nothing here
 * decides whether a string is covered.
 *
 * A real parser, for the reason `./leak-sweep-scan.ts` gives at length: a regex
 * finds the shapes its author thought of, and this sweep exists for the string
 * nobody anticipated.
 *
 * ## THE COVERED-SURFACE CONTRACT
 *
 * Written down here rather than left implicit in a selector, because a gate's
 * scope that nobody stated is indistinguishable from a bug — and because the
 * completeness of this list is enforced below rather than maintained by
 * attention.
 *
 * **Documents.** `.html` only. The sitemaps, `robots.txt` and the web manifest
 * carry no prose a reader is meant to understand; the locale TAG on them is the
 * leak sweep's business, not this one's. Only PSEUDO documents yield loci —
 * grading a market page would be grading English against a bracket rule.
 *
 * **In scope, four kinds:**
 *
 *  1. `text` — character data belonging to an element in `<body>`.
 *  2. `attribute` — the five `USER_FACING_ATTRIBUTES`, anywhere in the document.
 *  3. `title` — the `<title>` element's text.
 *  4. `meta` — the `content` of a `<meta>` classified `COPY_BEARING_META`.
 *  5. `json-ld` — string leaves of a `<script type="application/ld+json">`.
 *
 * **Out of scope, and why:**
 *
 *  - `<script>` and `<style>` bodies, and `<template>` and `<noscript>` content.
 *    They are text nodes to the DOM and are not rendered as copy. Executable
 *    script text is compiled output; a stylesheet is not read by anyone.
 *    (`application/ld+json` is DATA, is parsed as JSON, and is fully in scope —
 *    the same distinction `leak-sweep-scan.ts` draws.)
 *  - Anything under `[hidden]` or `[aria-hidden="true"]`. Not presented to a
 *    reader or to assistive technology.
 *  - `<meta>` classified `NON_COPY_META` — a URL, a directive, a dimension.
 *  - Whitespace-only text.
 *
 * **The completeness alarm, which is what keeps this from being an enumeration
 * maintained by attention:** every `<meta>` carrying a `content` attribute must
 * land in `COPY_BEARING_META` or `NON_COPY_META`. One in neither is a FINDING
 * naming the meta, not a silent skip. So a new copy-bearing metadata surface
 * cannot become uncovered without someone being told; the same shape
 * `scripts/template-unit-tests.ts` uses for its two buckets.
 *
 * **What it is keyed BY, stated because the alarm's scope is exactly this list:**
 * `name`, then `property`, then `itemprop` — the first the element carries.
 * `itemprop` is in the list because microdata metadata is copy (`<meta
 * itemprop="name" content="…">` is a title), so keying only on `name`/`property`
 * would let a whole metadata vocabulary through unseen.
 *
 * Two cases are decided by the HTML specification rather than by judgement, and
 * neither is a silent skip:
 *
 *  - A `<meta>` keyed ONLY by `http-equiv` is a pragma directive — an HTTP
 *    response header in element form. It is machine by construction, is counted
 *    as such, and needs no bucket entry, for the same reason JSON-LD's `@`
 *    keywords are decided in code rather than in the allowlist.
 *  - A `<meta content>` carrying NONE of those four attributes is a FINDING.
 *    There is nothing to classify it by, and it renders nowhere — which makes it
 *    a defect in the page rather than a `<meta>` this sweep may skip.
 *
 * A `<meta>` with no `content` at all (`<meta charset="utf-8">`) carries no value
 * and is not counted: there is no string there to grade.
 *
 * @see ./string-coverage.ts — the property and the buckets
 * @see ./string-coverage-allowlist.ts — the committed exception list
 */

import { createComparator, toLocaleTag } from '@galanov-and-co/i18n';
import { JSDOM } from 'jsdom';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { isPseudoRoute } from './leak-sweep-scan.ts';
import type {
  AllowlistEntry,
  CoveredLocus,
  LocusKind,
  UnclassifiedMeta,
} from './string-coverage.ts';
import { COPY_BEARING_META, NON_COPY_META, USER_FACING_ATTRIBUTES } from './string-coverage.ts';

/** Elements whose character data is never rendered copy. */
const NON_COPY_TEXT_PARENTS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT']);

/** Stands in for the key a `<meta content>` would have been classified by. */
export const UNKEYED_META = '(no name, property, itemprop or http-equiv)';

/** What one scan produced. */
export interface ScanResult {
  /** Every `.html` document under `dist/`. */
  readonly documents: number;
  readonly pseudoDocuments: number;
  readonly loci: readonly CoveredLocus[];
  readonly unclassifiedMetas: readonly UnclassifiedMeta[];
  readonly metasSeen: number;
  readonly metasCopyBearing: number;
  readonly metasNonCopy: number;
}

/**
 * Orders directory entries. The locale is stated, never the runtime's, so two hosts
 * walk `dist/` in one order (`portfolio/rules/i18n.md` §4).
 */
const compareEntryNames = createComparator(toLocaleTag('en'));

/** Every `.html` file in `dist/`, depth-first, in a stable order. */
async function collectHtml(distDir: string): Promise<{ file: string; content: string }[]> {
  const found: { file: string; content: string }[] = [];

  async function walk(dir: string): Promise<void> {
    // A missing `dist/` is 0 documents, not a crash: the self-proof already
    // fails an empty set with "build first", and says so more usefully than an
    // ENOENT would.
    let listing;
    try {
      listing = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && dir === distDir) return;
      throw error;
    }
    for (const entry of listing.sort((left, right) => compareEntryNames(left.name, right.name))) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
        continue;
      }
      if (!/\.html?$/i.test(entry.name)) continue;
      found.push({
        file: path.relative(distDir, absolute).split(path.sep).join('/'),
        content: await readFile(absolute, 'utf-8'),
      });
    }
  }

  await walk(distDir);
  return found;
}

/** A locator a reader can find the element by: `meta[property="og:title"] (#3)`. */
function describeElement(element: Element, ordinal: number): string {
  const tag = element.nodeName.toLowerCase();
  for (const attribute of ['property', 'name', 'id', 'itemprop', 'hreflang']) {
    const value = element.getAttribute(attribute);
    if (value !== null && value !== '') return `${tag}[${attribute}="${value}"] (#${ordinal})`;
  }
  return `${tag} (#${ordinal})`;
}

/** Is this element, or an ancestor of it, hidden from readers and assistive tech? */
function isHidden(element: Element): boolean {
  for (let node: Element | null = element; node !== null; node = node.parentElement) {
    if (node.hasAttribute('hidden')) return true;
    if ((node.getAttribute('aria-hidden') ?? '').toLowerCase() === 'true') return true;
  }
  return false;
}

/** Is this element inside `<body>`? Head text is graded by its own kinds. */
function isInBody(element: Element, body: Element | null): boolean {
  if (body === null) return false;
  return body === element || body.contains(element);
}

/**
 * Which allowlist entries match this locus.
 *
 * The selector match happens HERE because this is the half with a DOM.
 * `./string-coverage.ts` counts what this returns and never evaluates a
 * selector — a bad selector therefore throws at scan time with the entry named,
 * rather than silently matching nothing and being reported as a dead entry.
 */
function matchAllowlist(
  element: Element,
  attribute: string,
  allowlist: readonly AllowlistEntry[],
): number[] {
  const matches: number[] = [];
  allowlist.forEach((entry, index) => {
    if (entry.attribute !== undefined && entry.attribute !== attribute) return;
    let selectorMatches: boolean;
    try {
      selectorMatches = element.matches(entry.selector);
    } catch (error) {
      throw new Error(
        `string-coverage-allowlist.ts entry #${index} has an unusable selector ` +
          `\`${entry.selector}\`: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (selectorMatches) matches.push(index);
  });
  return matches;
}

/** Walk a parsed JSON value, reporting every string leaf that is copy. */
function jsonCopyLeaves(
  value: unknown,
  pointer: string,
  key: string,
  emit: (pointer: string, value: string) => void,
): void {
  if (typeof value === 'string') {
    // `@context`, `@type`, `@id` are JSON-LD KEYWORDS by specification, and
    // their values are vocabulary tokens rather than copy. An absolute URL is
    // never copy either. Both are structural facts about JSON-LD, not a
    // judgement about this template's data — which is why they live in the code
    // rather than in the allowlist.
    if (key.startsWith('@')) return;
    if (/^[a-z][a-z0-9+.-]*:\S/i.test(value.trim())) return;
    emit(pointer, value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      jsonCopyLeaves(item, `${pointer}[${index}]`, key, emit);
    });
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [childKey, item] of Object.entries(value)) {
      jsonCopyLeaves(item, `${pointer}.${childKey}`, childKey, emit);
    }
  }
}

/** Parse every pseudo `.html` document under `dist/` and grade its surfaces. */
export async function scanPseudoDocuments(options: {
  readonly distDir: string;
  readonly pseudoTag: string;
  readonly basePath: string;
  readonly allowlist: readonly AllowlistEntry[];
}): Promise<ScanResult> {
  const files = await collectHtml(options.distDir);
  const loci: CoveredLocus[] = [];
  const unclassifiedMetas: UnclassifiedMeta[] = [];
  let pseudoDocuments = 0;
  let metasSeen = 0;
  let metasCopyBearing = 0;
  let metasNonCopy = 0;

  for (const { file, content } of files) {
    if (!isPseudoRoute(file, options.pseudoTag, options.basePath)) continue;
    pseudoDocuments += 1;

    const document = new JSDOM(content, { contentType: 'text/html' }).window.document;
    const body = document.body;
    const ordinals = new Map<string, number>();

    const push = (
      element: Element,
      locator: string,
      attribute: string,
      value: string,
      kind: LocusKind,
    ): void => {
      if (value.trim() === '') return;
      loci.push({
        file,
        element: locator,
        attribute,
        value,
        kind,
        allowlistMatches: matchAllowlist(element, attribute, options.allowlist),
      });
    };

    for (const element of Array.from(document.querySelectorAll('*'))) {
      const tag = element.nodeName.toLowerCase();
      const ordinal = (ordinals.get(tag) ?? 0) + 1;
      ordinals.set(tag, ordinal);
      const locator = describeElement(element, ordinal);

      if (tag === 'title') {
        push(element, locator, '#text', element.textContent ?? '', 'title');
        continue;
      }

      if (tag === 'meta') {
        const content_ = element.getAttribute('content');
        if (content_ === null) continue;
        metasSeen += 1;
        // The first of the three that carries a NON-EMPTY value. `??` alone
        // would stop at a present-but-empty `name=""` and call the element
        // unkeyed while its `property` sat right beside it.
        const name =
          ['name', 'property', 'itemprop']
            .map((attribute) => element.getAttribute(attribute) ?? '')
            .find((value) => value !== '') ?? '';
        if (name === '') {
          // A pragma directive is an HTTP header in element form — machine by
          // specification, not by anyone's judgement, so it is counted rather
          // than reported and needs no bucket entry.
          if ((element.getAttribute('http-equiv') ?? '') !== '') {
            metasNonCopy += 1;
            continue;
          }
          unclassifiedMetas.push({ file, name: UNKEYED_META, content: content_ });
          continue;
        }
        // `Object.hasOwn`, not `in`: `'toString' in COPY_BEARING_META` is true,
        // so a `<meta name="toString">` would be classified copy-bearing off the
        // prototype chain and silently escape the completeness alarm.
        if (Object.hasOwn(COPY_BEARING_META, name)) {
          metasCopyBearing += 1;
          push(element, locator, 'content', content_, 'meta');
        } else if (Object.hasOwn(NON_COPY_META, name)) {
          metasNonCopy += 1;
        } else {
          unclassifiedMetas.push({ file, name, content: content_ });
        }
        continue;
      }

      if (tag === 'script') {
        if ((element.getAttribute('type') ?? '').toLowerCase() !== 'application/ld+json') continue;
        let parsed: unknown;
        try {
          parsed = JSON.parse(element.textContent ?? '');
        } catch {
          // Unparseable structured data is a defect this sweep is not the owner
          // of; skipping it here is not a silence, because `seo:check` validates
          // the JSON-LD block and fails on exactly this.
          continue;
        }
        jsonCopyLeaves(parsed, '$', '', (pointer, value) => {
          push(element, locator, pointer, value, 'json-ld');
        });
        continue;
      }

      if (NON_COPY_TEXT_PARENTS.has(element.nodeName)) continue;
      if (isHidden(element)) continue;

      for (const attribute of USER_FACING_ATTRIBUTES) {
        const value = element.getAttribute(attribute);
        if (value !== null) push(element, locator, attribute, value, 'attribute');
      }

      if (!isInBody(element, body)) continue;
      // Character data belonging to this element itself, not to its descendants:
      // otherwise every ancestor re-reports the same text.
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType !== 3) continue;
        push(element, locator, '#text', child.textContent ?? '', 'text');
      }
    }
  }

  return {
    documents: files.length,
    pseudoDocuments,
    loci,
    unclassifiedMetas,
    metasSeen,
    metasCopyBearing,
    metasNonCopy,
  };
}
