/**
 * The build check for a page's language picker markup: every hook of the lean attribute contract that the
 * `./picker` module reads (the package README, "Language picker"), so a product's build test fails on markup the
 * module would bind wrongly or not at all.
 *
 * The document is typed structurally, by the members read here, so this entry point needs no DOM library: a
 * product passes the `document` of its HTML parser (jsdom, linkedom, a browser).
 */
import { LANGUAGES, PSEUDO_LOCALES } from '../registry/languages.js';

/** The members of an element the check reads. */
export interface MarkupElement {
  readonly tagName: string;
  readonly textContent: string | null;
  readonly children: ArrayLike<MarkupElement>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  querySelector(selectors: string): MarkupElement | null;
  querySelectorAll(selectors: string): ArrayLike<MarkupElement>;
  closest(selectors: string): MarkupElement | null;
}

/** The members of a document the check reads. */
export interface MarkupDocument {
  querySelector(selectors: string): MarkupElement | null;
  querySelectorAll(selectors: string): ArrayLike<MarkupElement>;
}

export interface PickerMarkupOptions {
  /** The tags the component ships; pseudo-locales are left out of the rows. */
  readonly shipped: readonly string[];
  /** The page's language: its row carries `aria-current="true"`, unless it is a pseudo-locale. */
  readonly current: string;
}

const PSEUDO = new Set(PSEUDO_LOCALES.map(({ code }) => code));
const DIRECTION = new Map(LANGUAGES.map(({ code, direction }) => [code, direction]));

const attribute = (element: MarkupElement, name: string): string =>
  element.getAttribute(name)?.trim() ?? '';

/** Whether `element` has an accessible name: `aria-label`, `aria-labelledby` or text. */
const named = (element: MarkupElement): boolean =>
  attribute(element, 'aria-label') !== '' ||
  attribute(element, 'aria-labelledby') !== '' ||
  (element.textContent ?? '').trim() !== '';

/**
 * The problems in a page's language picker markup, each naming the hook or attribute at fault; empty when the markup
 * is complete. A page with no picker root reports that alone.
 */
export function checkPickerMarkup(
  document: MarkupDocument,
  { shipped, current }: PickerMarkupOptions,
): string[] {
  const problems: string[] = [];
  const roots = Array.from(document.querySelectorAll('[data-lang-picker]'));
  const [root] = roots;
  if (root === undefined) return ['no [data-lang-picker] root'];
  if (roots.length > 1) problems.push(`${roots.length} [data-lang-picker] roots; a page has one`);
  const id = attribute(root, 'id');
  if (!root.hasAttribute('popover')) problems.push('[data-lang-picker] has no popover attribute');
  if (id === '') problems.push('[data-lang-picker] has no id');

  const triggers =
    id === '' ? [] : Array.from(document.querySelectorAll(`[popovertarget="${id}"]`));
  if (id !== '' && triggers.length === 0) problems.push(`no trigger: no [popovertarget="${id}"]`);
  for (const trigger of triggers) {
    if (!named(trigger)) problems.push('a [popovertarget] trigger has no accessible name');
    if (trigger.hasAttribute('aria-expanded'))
      problems.push('a [popovertarget] trigger has a static aria-expanded');
  }

  const search = root.querySelector('[data-lang-search]');
  if (search !== null) {
    if (search.tagName !== 'INPUT') problems.push('[data-lang-search] is not an input');
    const searchId = attribute(search, 'id');
    const labelled =
      named(search) ||
      search.closest('label') !== null ||
      (searchId !== '' && document.querySelector(`label[for="${searchId}"]`) !== null);
    if (!labelled) problems.push('[data-lang-search] has no label');
  }

  const list = root.querySelector('[data-lang-list]');
  if (list === null) problems.push('no [data-lang-list]');
  const expected = new Set(shipped.filter((tag) => !PSEUDO.has(tag)));
  const seen = new Set<string>();
  const currents: string[] = [];
  for (const row of Array.from(list?.children ?? [])) {
    const link = row.querySelector('a[href][hreflang]');
    if (link === null) {
      problems.push('a [data-lang-list] row has no a[href][hreflang]');
      continue;
    }
    // Untrimmed, as the module reads `link.hreflang`: a padded tag never matches.
    const tag = link.getAttribute('hreflang') ?? '';
    if (seen.has(tag)) problems.push(`two rows for ${tag}`);
    seen.add(tag);
    if (!expected.has(tag)) problems.push(`row for ${tag}, which is not shipped`);
    // The element the module reads: the link's first [lang][dir], which gives the offer its lang and dir. Search
    // reads only the link's text, so the own name belongs inside the link.
    const own = link.querySelector('[lang][dir]');
    if (own === null)
      problems.push(`row ${tag}'s link has no own-name element with lang="${tag}" and dir`);
    // Untrimmed: the module copies both onto the offer as written.
    else if (own.getAttribute('lang') !== tag)
      problems.push(
        `row ${tag}'s link's first [lang][dir] has lang="${own.getAttribute('lang') ?? ''}", not its own name's "${tag}"`,
      );
    else if (DIRECTION.has(tag) && own.getAttribute('dir') !== DIRECTION.get(tag)) {
      problems.push(
        `row ${tag}'s own name has dir="${own.getAttribute('dir') ?? ''}", not "${DIRECTION.get(tag) ?? ''}"`,
      );
    }
    const ariaCurrent = link.getAttribute('aria-current');
    if (ariaCurrent === 'true') currents.push(tag);
    else if (ariaCurrent !== null)
      problems.push(`row ${tag} has aria-current="${ariaCurrent}", not "true"`);
  }
  for (const tag of expected)
    if (list !== null && !seen.has(tag)) problems.push(`no row for ${tag}`);
  if (PSEUDO.has(current)) {
    if (currents.length > 0)
      problems.push(`aria-current on ${currents.join(', ')} on a pseudo-locale page`);
  } else if (currents.length !== 1 || currents[0] !== current) {
    problems.push(
      `aria-current="true" on ${currents.join(', ') || 'no row'}, not on ${current} alone`,
    );
  }

  const empty = root.querySelector('[data-lang-empty]');
  if (empty === null) problems.push('no [data-lang-empty]');
  else {
    if (attribute(empty, 'role') !== 'status')
      problems.push('[data-lang-empty] has no role="status"');
    if (!empty.hasAttribute('hidden')) problems.push('[data-lang-empty] is not hidden');
  }

  const offer = document.querySelector('[data-lang-offer]');
  if (offer !== null) {
    if (attribute(offer, 'data-lang-offer') === '')
      problems.push('[data-lang-offer] names no URL prefix');
    if (!offer.hasAttribute('hidden')) problems.push('[data-lang-offer] is not hidden');
    if (offer.querySelector('[data-lang-offer-line]') === null)
      problems.push('no [data-lang-offer-line] in the offer');
    if (offer.querySelector('a[data-lang-offer-link]') === null)
      problems.push('no a[data-lang-offer-link] in the offer');
    if (offer.querySelector('button[data-lang-offer-close]') === null) {
      problems.push('no button[data-lang-offer-close] in the offer');
    }
  }

  const suggestion = document.querySelector('[data-lang-suggestion]');
  if (suggestion !== null) problems.push(...suggestionProblems(suggestion, shipped));
  return problems;
}

/**
 * The problems in a suggestion line the server rendered whole (`offerTag` from `./routing`), which the module neither
 * decides nor fills: shown, in a shipped language with its `dir`, its line and link written, the link leading to that
 * language, and the close button named.
 */
function suggestionProblems(suggestion: MarkupElement, shipped: readonly string[]): string[] {
  const problems: string[] = [];
  const tag = attribute(suggestion, 'lang');
  if (suggestion.hasAttribute('data-lang-offer'))
    problems.push('[data-lang-suggestion] carries data-lang-offer; the module would decide it again');
  if (suggestion.hasAttribute('hidden')) problems.push('[data-lang-suggestion] is hidden');
  if (!shipped.includes(tag) || PSEUDO.has(tag))
    problems.push(`[data-lang-suggestion] lang="${tag}" is not a shipped language`);
  else if (DIRECTION.has(tag) && attribute(suggestion, 'dir') !== DIRECTION.get(tag))
    problems.push(`[data-lang-suggestion] dir="${attribute(suggestion, 'dir')}", not "${DIRECTION.get(tag) ?? ''}"`);
  const line = suggestion.querySelector('[data-lang-offer-line]');
  if (line === null || (line.textContent ?? '').trim() === '')
    problems.push('no written [data-lang-offer-line] in the suggestion');
  const link = suggestion.querySelector('a[data-lang-offer-link]');
  if (link === null || (link.textContent ?? '').trim() === '')
    problems.push('no written a[data-lang-offer-link] in the suggestion');
  else if (attribute(link, 'href') === '' || attribute(link, 'hreflang') !== tag)
    problems.push(`the suggestion's link has no href or its hreflang is not "${tag}"`);
  const close = suggestion.querySelector('button[data-lang-offer-close]');
  if (close === null) problems.push('no button[data-lang-offer-close] in the suggestion');
  else if (attribute(close, 'aria-label') === '')
    problems.push('the suggestion\'s button[data-lang-offer-close] has no aria-label');
  return problems;
}
