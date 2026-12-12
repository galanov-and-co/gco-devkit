// @vitest-environment jsdom
/**
 * `checkPickerMarkup` (`src/build/picker-markup.ts`) over real documents. Kept under `src/picker/` so the DOM library
 * stays out of the package's root program.
 */
import { describe, expect, it } from 'vitest';

import { checkPickerMarkup } from '../build/picker-markup.js';
import { SHIPPED, pickerPage } from './page.fixture.js';

/** The fixture page in `current`, after `edit`. */
function page(
  current = 'en',
  edit: (document: Document) => void = () => undefined,
  options?: { offer?: boolean; suggestion?: boolean },
): Document {
  const document = new DOMParser().parseFromString(
    `<!doctype html><html lang="${current}"><body>${pickerPage(current, options)}`,
    'text/html',
  );
  edit(document);
  return document;
}

const check = (document: Document, current = 'en'): string[] =>
  checkPickerMarkup(document, { shipped: SHIPPED, current });
const one = (document: Document, selector: string): Element => document.querySelector(selector)!;

describe('checkPickerMarkup', () => {
  it('finds nothing in complete markup, with or without the offer, and on a pseudo-locale page with no current row', () => {
    expect(check(page())).toEqual([]);
    expect(check(page('ar'), 'ar')).toEqual([]);
    expect(check(page('en', undefined, { offer: false }))).toEqual([]);
    expect(check(page('en-XA'), 'en-XA')).toEqual([]);
  });

  // One seeded fixture per hook: each fails, naming what is missing.
  it.each<[string, (document: Document) => void, RegExp]>([
    [
      'no picker root',
      (d) => one(d, '[data-lang-picker]').removeAttribute('data-lang-picker'),
      /no \[data-lang-picker\] root/,
    ],
    [
      'no popover',
      (d) => one(d, '[data-lang-picker]').removeAttribute('popover'),
      /has no popover attribute/,
    ],
    [
      'no id',
      (d) => one(d, '[data-lang-picker]').removeAttribute('id'),
      /\[data-lang-picker\] has no id/,
    ],
    [
      'no trigger',
      (d) => d.querySelectorAll('[popovertarget]').forEach((trigger) => trigger.remove()),
      /no trigger: no \[popovertarget="languages"\]/,
    ],
    [
      'an unnamed trigger',
      (d) => (one(d, 'footer [popovertarget]').textContent = ''),
      /trigger has no accessible name/,
    ],
    [
      'a static aria-expanded',
      (d) => one(d, '[popovertarget]').setAttribute('aria-expanded', 'false'),
      /static aria-expanded/,
    ],
    [
      'an unlabelled search',
      (d) => one(d, 'label').replaceWith(one(d, '[data-lang-search]')),
      /\[data-lang-search\] has no label/,
    ],
    [
      'no list',
      (d) => one(d, '[data-lang-list]').removeAttribute('data-lang-list'),
      /no \[data-lang-list\]/,
    ],
    [
      'a row without a link',
      (d) => one(d, 'a[hreflang="de"]').removeAttribute('href'),
      /row has no a\[href\]\[hreflang\]/,
    ],
    ['a missing row', (d) => one(d, 'a[hreflang="de"]').closest('li')!.remove(), /no row for de/],
    [
      'a row not shipped',
      (d) => one(d, 'a[hreflang="de"]').setAttribute('hreflang', 'tlh'),
      /row for tlh, which is not shipped/,
    ],
    [
      'a padded hreflang',
      (d) => one(d, 'a[hreflang="de"]').setAttribute('hreflang', ' de'),
      /row for  de, which is not shipped/,
    ],
    [
      'a pseudo-locale row',
      (d) => one(d, 'a[hreflang="de"]').setAttribute('hreflang', 'en-XA'),
      /row for en-XA, which is not shipped/,
    ],
    [
      'a duplicate row',
      (d) =>
        one(d, '[data-lang-list]').append(
          one(d, 'a[hreflang="de"]').closest('li')!.cloneNode(true),
        ),
      /two rows for de/,
    ],
    [
      'an own name without lang',
      (d) => one(d, 'a[hreflang="de"] [lang]').removeAttribute('lang'),
      /row de's link has no own-name element with lang="de" and dir/,
    ],
    [
      'an own name outside the link',
      (d) => one(d, 'a[hreflang="de"]').before(one(d, 'a[hreflang="de"] [lang]')),
      /row de's link has no own-name element with lang="de" and dir/,
    ],
    [
      'another language marked ahead of the own name',
      (d) => {
        const own = one(d, 'a[hreflang="ar"] [lang]');
        own.before(Object.assign(d.createElement('span'), { lang: 'en', dir: 'ltr', textContent: 'Arabic' }), ' ');
      },
      /row ar's link's first \[lang\]\[dir\] has lang="en", not its own name's "ar"/,
    ],
    [
      'an own name without dir',
      (d) => one(d, 'a[hreflang="ar"] [lang]').removeAttribute('dir'),
      /row ar's link has no own-name element/,
    ],
    [
      'a padded own-name lang',
      (d) => one(d, 'a[hreflang="ar"] [lang]').setAttribute('lang', ' ar'),
      /row ar's link's first \[lang\]\[dir\] has lang=" ar", not its own name's "ar"/,
    ],
    [
      'a padded own-name dir',
      (d) => one(d, 'a[hreflang="ar"] [lang]').setAttribute('dir', ' rtl'),
      /row ar's own name has dir=" rtl", not "rtl"/,
    ],
    [
      'an own name with the wrong dir',
      (d) => one(d, 'a[hreflang="ar"] [lang]').setAttribute('dir', 'ltr'),
      /row ar's own name has dir="ltr", not "rtl"/,
    ],
    [
      'no current row',
      (d) => one(d, '[aria-current]').removeAttribute('aria-current'),
      /aria-current="true" on no row, not on en alone/,
    ],
    [
      'the current row elsewhere',
      (d) => {
        one(d, '[aria-current]').removeAttribute('aria-current');
        one(d, 'a[hreflang="de"]').setAttribute('aria-current', 'true');
      },
      /aria-current="true" on de, not on en alone/,
    ],
    [
      'two current rows',
      (d) => one(d, 'a[hreflang="de"]').setAttribute('aria-current', 'true'),
      /aria-current="true" on de, en, not on en alone/,
    ],
    [
      'aria-current="page"',
      (d) => one(d, '[aria-current]').setAttribute('aria-current', 'page'),
      /row en has aria-current="page", not "true"/,
    ],
    ['no empty status', (d) => one(d, '[data-lang-empty]').remove(), /no \[data-lang-empty\]/],
    [
      'an empty status without role',
      (d) => one(d, '[data-lang-empty]').removeAttribute('role'),
      /\[data-lang-empty\] has no role="status"/,
    ],
    [
      'an empty status shown',
      (d) => one(d, '[data-lang-empty]').removeAttribute('hidden'),
      /\[data-lang-empty\] is not hidden/,
    ],
    [
      'an offer with no prefix',
      (d) => one(d, '[data-lang-offer]').setAttribute('data-lang-offer', ''),
      /\[data-lang-offer\] names no URL prefix/,
    ],
    [
      'an offer shown',
      (d) => one(d, '[data-lang-offer]').removeAttribute('hidden'),
      /\[data-lang-offer\] is not hidden/,
    ],
    [
      'an offer without its line',
      (d) => one(d, '[data-lang-offer-line]').remove(),
      /no \[data-lang-offer-line\]/,
    ],
    [
      'an offer without its link',
      (d) => one(d, '[data-lang-offer-link]').remove(),
      /no a\[data-lang-offer-link\]/,
    ],
    [
      'an offer whose close is not a button',
      (d) =>
        one(d, '[data-lang-offer-close]').replaceWith(
          Object.assign(d.createElement('span'), { textContent: '×' }),
        ),
      /no button\[data-lang-offer-close\]/,
    ],
  ])('names %s', (_, edit, problem) => {
    expect(check(page('en', edit)).join('\n')).toMatch(problem);
  });

  it('finds nothing in a complete suggestion line the server rendered', () => {
    expect(check(page('en', undefined, { suggestion: true }))).toEqual([]);
  });

  // One seeded fixture per check of the server-rendered line: each fails, naming what is wrong.
  it.each<[string, (document: Document) => void, RegExp]>([
    [
      'a suggestion the module would decide again',
      (d) => one(d, '[data-lang-suggestion]').setAttribute('data-lang-offer', '/i18n/offer'),
      /\[data-lang-suggestion\] carries data-lang-offer/,
    ],
    [
      'a suggestion hidden',
      (d) => one(d, '[data-lang-suggestion]').setAttribute('hidden', ''),
      /\[data-lang-suggestion\] is hidden/,
    ],
    [
      'a suggestion in no shipped language',
      (d) => one(d, '[data-lang-suggestion]').setAttribute('lang', 'en-XA'),
      /\[data-lang-suggestion\] lang="en-XA" is not a shipped language/,
    ],
    [
      'a suggestion in the wrong direction',
      (d) => one(d, '[data-lang-suggestion]').setAttribute('dir', 'ltr'),
      /\[data-lang-suggestion\] dir="ltr", not "rtl"/,
    ],
    [
      'a suggestion with an empty line',
      (d) => (one(d, '[data-lang-suggestion] [data-lang-offer-line]').textContent = ''),
      /no written \[data-lang-offer-line\] in the suggestion/,
    ],
    [
      'a suggestion whose link is not an a',
      (d) =>
        one(d, '[data-lang-suggestion] [data-lang-offer-link]').replaceWith(
          Object.assign(d.createElement('span'), { textContent: 'اقرأها' }),
        ),
      /no written a\[data-lang-offer-link\] in the suggestion/,
    ],
    [
      'a suggestion whose link leads to another language',
      (d) => one(d, '[data-lang-suggestion] [data-lang-offer-link]').setAttribute('hreflang', 'de'),
      /the suggestion's link has no href or its hreflang is not "ar"/,
    ],
    [
      'a suggestion whose close is unnamed',
      (d) => one(d, '[data-lang-suggestion] [data-lang-offer-close]').removeAttribute('aria-label'),
      /the suggestion's button\[data-lang-offer-close\] has no aria-label/,
    ],
    [
      'a suggestion with no close',
      (d) => one(d, '[data-lang-suggestion] [data-lang-offer-close]').remove(),
      /no button\[data-lang-offer-close\] in the suggestion/,
    ],
  ])('names %s', (_, edit, problem) => {
    expect(check(page('en', edit, { suggestion: true })).join('\n')).toMatch(problem);
  });

  it('names a second root and a search that is not an input', () => {
    const twoRoots = page('en', (d) => {
      const second = d.createElement('div');
      second.setAttribute('data-lang-picker', '');
      d.body.append(second);
    });
    expect(check(twoRoots)).toContain('2 [data-lang-picker] roots; a page has one');
    const notInput = page('en', (d) => {
      const div = d.createElement('div');
      div.setAttribute('data-lang-search', '');
      div.setAttribute('aria-label', 'Search');
      one(d, '[data-lang-search]').closest('label')!.replaceWith(div);
    });
    expect(check(notInput)).toEqual(['[data-lang-search] is not an input']);
  });

  it('names aria-current on a pseudo-locale page', () => {
    const pseudo = page('en-XA', (d) =>
      one(d, 'a[hreflang="en"]').setAttribute('aria-current', 'true'),
    );
    expect(check(pseudo, 'en-XA')).toEqual(['aria-current on en on a pseudo-locale page']);
  });

  it('accepts a search labelled by aria-label or label[for]', () => {
    const byFor = page('en', (d) => {
      const input = one(d, '[data-lang-search]');
      input.id = 'q';
      const label = d.createElement('label');
      label.htmlFor = 'q';
      label.textContent = 'Search';
      one(d, 'label').replaceWith(label, input);
    });
    expect(check(byFor)).toEqual([]);
    const byAria = page('en', (d) => {
      const input = one(d, '[data-lang-search]');
      input.setAttribute('aria-label', 'Search');
      one(d, 'label').replaceWith(input);
    });
    expect(check(byAria)).toEqual([]);
  });
});
