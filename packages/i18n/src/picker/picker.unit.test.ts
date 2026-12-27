// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeMatchTable } from '../build/picker-table.js';
import { localeCookie, OFFER_DISMISSED_COOKIE } from '../routing/cookie.js';
import { initLanguagePicker } from './index.js';
import { SHIPPED, pickerPage } from './page.fixture.js';

const TABLE = writeMatchTable(SHIPPED.filter((tag) => !tag.includes('-X')));
const OFFER_STRINGS = {
  line: 'Diese Seite gibt es auf Deutsch.',
  link: 'Auf Deutsch lesen',
  close: 'Schließen',
};

/** The requests the offer made, each answered from `answer`. */
let fetched: string[];
let answer: (url: string) => Promise<Response>;

function setLanguages(languages: readonly string[]): void {
  Object.defineProperty(window.navigator, 'languages', { value: languages, configurable: true });
}

function clearCookies(): void {
  for (const name of ['locale', 'lang-offer', 'xlocale']) document.cookie = `${name}=; Path=/; Max-Age=0`;
}

/**
 * Renders the fixture page in `page`'s language and binds it, as a product's script does at load, then opens it
 * from its first trigger unless `open` is false.
 */
function load(
  page = 'en',
  { offer, open = true }: { offer?: boolean; open?: boolean } = {},
  edit?: () => void,
): HTMLElement {
  document.documentElement.lang = page;
  document.body.innerHTML = pickerPage(page, { offer });
  edit?.();
  const picker = document.querySelector<HTMLElement>('[data-lang-picker]')!;
  // jsdom has no popover API and hides every [popover], since its :popover-open never matches, and it will not
  // focus inside a `display: none` ancestor. The stub holds the open state as an inline display, which beats that
  // rule. As a browser does, it fires beforetoggle before the change, then toggle; it fires toggle once per change
  // and at once, where a browser queues it and may merge a task's changes.
  let isOpen = false;
  const setOpen = (state: boolean): void => {
    if (state === isOpen) return;
    isOpen = state;
    const newState = state ? 'open' : 'closed';
    picker.dispatchEvent(Object.assign(new Event('beforetoggle'), { newState }));
    picker.style.display = state ? 'block' : '';
    if (state) shownOrder = visibleTags();
    picker.dispatchEvent(Object.assign(new Event('toggle'), { newState }));
  };
  // A close by neither a trigger nor the module, as a click outside makes.
  dismiss = () => setOpen(false);
  // The spy counts the module's closes only; a trigger click or dismiss() closes without it.
  picker.hidePopover = () => {
    hidePopover();
    setOpen(false);
  };
  picker.showPopover = () => setOpen(true);
  initLanguagePicker({ table: TABLE });
  // Bound after the module, as popovertarget's own activation runs after the page's click listeners.
  for (const trigger of document.querySelectorAll<HTMLElement>('[popovertarget]')) {
    trigger.addEventListener('click', () => setOpen(!isOpen));
  }
  if (open) q('[popovertarget]').click();
  return picker;
}

const hidePopover = vi.fn<() => void>();
/** The rows on screen in the first frame the picker was last open, before any toggle listener ran. */
let shownOrder: string[];
/** Light-dismisses the picker load() bound. */
let dismiss: () => void;

/** Settles the offer's fetch and JSON parse. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const q = <E extends HTMLElement = HTMLElement>(selector: string): E =>
  document.querySelector<E>(selector)!;
const search = (): HTMLInputElement => q('[data-lang-search]');
const visibleTags = (): string[] =>
  [...q('[data-lang-list]').children]
    .filter((row) => !(row as HTMLElement).hidden)
    .map((row) => row.querySelector('a')!.hreflang);
const link = (tag: string): HTMLAnchorElement => q(`a[hreflang="${tag}"]`);
const suggestedTags = (): string[] =>
  [...document.querySelectorAll('[data-lang-suggested]')].map((row) => row.querySelector('a')!.hreflang);

function type(value: string): void {
  search().value = value;
  search().dispatchEvent(new Event('input'));
}

function press(target: Element, key: string): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  clearCookies();
  hidePopover.mockClear();
  shownOrder = [];
  // No browser language matches, so the list keeps its own order unless a test sets one.
  setLanguages(['xx']);
  fetched = [];
  answer = () => Promise.resolve(new Response(JSON.stringify(OFFER_STRINGS)));
  vi.stubGlobal('fetch', (url: string) => {
    fetched.push(url);
    return answer(url);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearCookies();
});

describe('initLanguagePicker', () => {
  it('sets aria-expanded="false" on every trigger and follows the popover', () => {
    load('en', { open: false });
    const expanded = (): (string | null)[] =>
      [...document.querySelectorAll('[popovertarget="languages"]')].map((trigger) =>
        trigger.getAttribute('aria-expanded'),
      );
    expect(expanded()).toEqual(['false', 'false']);
    q('footer [popovertarget="languages"]').click();
    expect(expanded()).toEqual(['true', 'true']);
    // Closed with no trigger click, so aria-expanded must follow the popover's toggle, not the clicks.
    dismiss();
    expect(expanded()).toEqual(['false', 'false']);
    q('[popovertarget="languages"]').click();
    expect(expanded()).toEqual(['true', 'true']);
    q('[popovertarget="languages"]').click();
    expect(expanded()).toEqual(['false', 'false']);
    // A browser may merge an open and a close in one task into one toggle, so the state comes from newState.
    q('[data-lang-picker]').dispatchEvent(Object.assign(new Event('toggle'), { newState: 'closed' }));
    expect(expanded()).toEqual(['false', 'false']);
  });

  it('ranks word starts before substrings, folds Latin accents, and shows the empty status on no match', () => {
    load();
    type('is');
    expect(visibleTags()).toEqual(['is', 'en', 'es', 'fr']);
    type('FRANCAIS');
    expect(visibleTags()).toEqual(['fr']);
    expect(q('[data-lang-empty]').hidden).toBe(true);
    type('zzz');
    expect(visibleTags()).toEqual([]);
    expect(q('[data-lang-empty]').hidden).toBe(false);
  });

  it('moves the browser languages to the top in DOM order, marked, and restores that order after a cleared search', () => {
    // The first four, each matched alone: fr-CA → fr, de, nothing for xx, pt-BR → pt; es is fifth.
    setLanguages(['fr-CA', 'de', 'xx', 'pt-BR', 'es']);
    load();
    const order = ['fr', 'de', 'pt', 'ar', 'en', 'es', 'is', 'pt-PT'];
    expect(visibleTags()).toEqual(order);
    expect(suggestedTags()).toEqual(['fr', 'de', 'pt']);
    type('portugu');
    expect(visibleTags()).toEqual(['pt', 'pt-PT']);
    type('');
    expect(visibleTags()).toEqual(order);
    expect(q('[data-lang-empty]').hidden).toBe(true);
  });

  it('leads with each matched row once when several browser languages match the same row', () => {
    setLanguages(['en-US', 'en', 'de']);
    load();
    expect(visibleTags().slice(0, 3)).toEqual(['en', 'de', 'ar']);
    search().focus();
    press(search(), 'ArrowDown');
    expect(document.activeElement).toBe(link('en'));
    press(link('en'), 'ArrowDown');
    expect(document.activeElement).toBe(link('de'));
  });

  it('moves through links with the arrows, Home and End, and sends a printable key to search', () => {
    load();
    search().focus();
    press(search(), 'ArrowDown');
    expect(document.activeElement).toBe(link('ar'));
    press(link('ar'), 'ArrowDown');
    expect(document.activeElement).toBe(link('de'));
    press(link('de'), 'End');
    expect(document.activeElement).toBe(link('pt-PT'));
    press(link('pt-PT'), 'Home');
    expect(document.activeElement).toBe(link('ar'));
    press(link('ar'), 'ArrowDown');
    press(link('de'), 'ArrowUp');
    expect(document.activeElement).toBe(link('ar'));
    press(link('ar'), 'ArrowUp');
    expect(document.activeElement).toBe(search());
    // Home and End stay with the field's caret, and a key typed in the field is the field's alone.
    expect(press(search(), 'Home').defaultPrevented).toBe(false);
    expect(press(search(), 'End').defaultPrevented).toBe(false);
    expect(press(search(), 'x').defaultPrevented).toBe(false);
    expect(search().value).toBe('');
    press(search(), 'ArrowDown');
    const typed = press(link('ar'), 'd');
    expect(typed.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(search());
    expect(search().value).toBe('d');
    expect(visibleTags()).toEqual(['de', 'is']);
    // A shortcut on a link stays with the browser.
    const shortcut = new KeyboardEvent('keydown', {
      key: 'c',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    link('de').dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(false);
    expect(search().value).toBe('d');
  });

  it('walks the rows in their ranked, on-screen order after a search', () => {
    load();
    type('is');
    expect(visibleTags()).toEqual(['is', 'en', 'es', 'fr']);
    search().focus();
    press(search(), 'ArrowDown');
    expect(document.activeElement).toBe(link('is'));
    press(link('is'), 'ArrowDown');
    expect(document.activeElement).toBe(link('en'));
    press(link('en'), 'End');
    expect(document.activeElement).toBe(link('fr'));
    press(link('fr'), 'Home');
    expect(document.activeElement).toBe(link('is'));
  });

  it('leaves keys on other elements in the popover to the browser', () => {
    load();
    const label = q('label');
    label.tabIndex = -1;
    label.focus();
    for (const key of ['ArrowDown', 'ArrowUp']) expect(press(label, key).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(label);
  });

  it('closes on one Escape, keeping the browser from clearing the field, and returns focus to the trigger that opened it', () => {
    load('en', { open: false });
    // Opened from each trigger in turn, focus must return to the one that opened it each time.
    for (const trigger of [q('footer [popovertarget="languages"]'), q('[popovertarget="languages"]')]) {
      hidePopover.mockClear();
      trigger.click();
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      type('deu');
      search().focus();
      expect(document.activeElement).toBe(search());
      const escape = press(search(), 'Escape');
      expect(escape.defaultPrevented).toBe(true);
      expect(hidePopover).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
    }
  });

  // Once the picker hides, the browser moves focus to the body, before or after `toggle`.
  it.each([
    ['still in the picker', () => undefined],
    ['on the body', () => search().blur()],
  ])('returns focus to the trigger that opened it on a close that leaves focus %s, without scrolling', (_, leave) => {
    load('en', { open: false });
    const trigger = q('footer [popovertarget="languages"]');
    const focus = vi.spyOn(trigger, 'focus');
    trigger.click();
    search().focus();
    leave();
    dismiss();
    expect(document.activeElement).toBe(trigger);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
  });

  it('returns focus to the trigger that opened it, not to a close button inside the picker', () => {
    load('en', { open: false }, () =>
      q('[data-lang-picker]').insertAdjacentHTML(
        'beforeend',
        '<button type="button" popovertarget="languages" popovertargetaction="hide">Close</button>',
      ),
    );
    q('[popovertarget="languages"]').click();
    const close = q('[data-lang-picker] [popovertarget="languages"]');
    // It opens nothing, so it is not announced as expanded.
    expect(close.hasAttribute('aria-expanded')).toBe(false);
    close.focus();
    close.click();
    expect(document.activeElement).toBe(q('[popovertarget="languages"]'));
  });

  it('leaves focus on a control outside the picker that took it as the picker closed', () => {
    load();
    q('[data-lang-offer]').hidden = false;
    const other = q('[data-lang-offer-close]');
    other.focus();
    dismiss();
    expect(document.activeElement).toBe(other);
  });

  // WebKit focuses no button or link a click lands on, so focus is on the body after each of these presses.
  it.each([
    ['another control', '[data-lang-offer-close]', false, 'BODY'],
    ['text it selected', 'footer', true, 'BODY'],
    ['plain text', 'footer', false, 'BUTTON'],
    ['the trigger that opened it', '[popovertarget="languages"]', false, 'BUTTON'],
    // Neither takes focus, so the press went nowhere.
    ['a disabled button', '#off', false, 'BUTTON'],
    ['a label with no field', '#bare', false, 'BUTTON'],
  ])('after a close by a press on %s, focus is where the person left it', (_, target, selects, focused) => {
    load('en', {}, () =>
      q('footer').insertAdjacentHTML('beforeend', '<button id="off" disabled>Off</button><label id="bare">Bare</label>'),
    );
    q(target).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    if (selects) getSelection()?.selectAllChildren(q(target));
    dismiss();
    expect(document.activeElement?.tagName).toBe(focused);
    getSelection()?.removeAllRanges();
  });

  it('forgets a press and the trigger once they are used', () => {
    const picker = load();
    q('[data-lang-offer-close]').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    dismiss();
    // The press closed the picker before, not this time.
    q('[popovertarget="languages"]').click();
    dismiss();
    expect(document.activeElement).toBe(q('[popovertarget="languages"]'));
    // A press that closed nothing, as one released inside the picker, is over at the next key.
    q('[popovertarget="languages"]').click();
    q('[data-lang-offer-close]').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    q('[popovertarget="languages"]').blur();
    press(document.body, 'Escape');
    dismiss();
    expect(document.activeElement).toBe(q('[popovertarget="languages"]'));
    // Opened by a script, it has no trigger to return to.
    q('[popovertarget="languages"]').blur();
    picker.showPopover();
    dismiss();
    expect(document.activeElement).toBe(document.body);
  });

  it.each([
    ['Escape', () => press(search(), 'Escape')],
    ['a click outside', () => dismiss()],
    ['its trigger', () => q('[popovertarget="languages"]').click()],
  ])('reopens unfiltered, browser languages first, after a search it closed on by %s', (_, close) => {
    setLanguages(['fr-CA', 'de']);
    load();
    const order = visibleTags();
    expect(order.slice(0, 2)).toEqual(['fr', 'de']);
    // `deutsch` moves a row from the middle of the list to its end; `zzz` hides every row.
    for (const query of ['deutsch', 'zzz']) {
      type(query);
      expect(visibleTags()).not.toEqual(order);
      search().focus();
      close();
      expect(q('[popovertarget="languages"]').getAttribute('aria-expanded')).toBe('false');
      // Reset on the close itself, so the closed popover holds nothing stale.
      expect(search().value).toBe('');
      expect(visibleTags()).toEqual(order);
      q('[popovertarget="languages"]').click();
      expect(search().value).toBe('');
      expect(visibleTags()).toEqual(order);
      expect(q('[data-lang-empty]').hidden).toBe(true);
      // The keyboard walks the restored rows, not the last search's.
      search().focus();
      press(search(), 'ArrowDown');
      expect(document.activeElement).toBe(link('fr'));
      press(link('fr'), 'End');
      expect(document.activeElement).toBe(link(order[order.length - 1]!));
    }
  });

  it('empties a search value the browser restored before the module ran', () => {
    load('en', { open: false }, () => {
      search().value = 'portugu';
    });
    expect(search().value).toBe('');
  });

  it('closes without an error when the page has no search field', () => {
    load('en', {}, () => q('[data-lang-search]').remove());
    // A listener's exception never reaches dispatchEvent's caller; it is reported as an error event on the window.
    const errors: unknown[] = [];
    const record = (event: ErrorEvent): void => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener('error', record);
    dismiss();
    window.removeEventListener('error', record);
    expect(errors).toEqual([]);
  });

  it('stores the choice in the locale cookie when a row is clicked', () => {
    load();
    link('es').addEventListener('click', (event) => event.preventDefault());
    // A real click lands on the text inside the link.
    link('es').querySelector<HTMLElement>('[lang]')!.click();
    expect(document.cookie).toBe('locale=es');
  });
});

describe('the chosen language', () => {
  // The fixture's rows in markup order: ar, de, en, es, fr, is, pt, pt-PT.
  it('leads with the row the locale cookie names, marked, then the browser languages, then the rest', () => {
    document.cookie = localeCookie('es');
    setLanguages(['fr-CA', 'de']);
    load();
    expect(visibleTags()).toEqual(['es', 'fr', 'de', 'ar', 'en', 'is', 'pt', 'pt-PT']);
    expect(suggestedTags()).toEqual(['es', 'fr', 'de']);
  });

  it('counts a chosen browser language once, and moves up no language past the fourth requested', () => {
    document.cookie = localeCookie('de');
    // The first four, each matched alone: fr-CA → fr, de, nothing for xx, pt-BR → pt; es is fifth.
    setLanguages(['fr-CA', 'de', 'xx', 'pt-BR', 'es']);
    load();
    expect(visibleTags()).toEqual(['de', 'fr', 'pt', 'ar', 'en', 'es', 'is', 'pt-PT']);
    expect(suggestedTags()).toEqual(['de', 'fr', 'pt']);
    // es, the fifth, keeps its markup place, unmarked.
    expect(link('es').closest('li')!.hasAttribute('data-lang-suggested')).toBe(false);
  });

  it('restores the chosen-first order after a cleared search and a reopen, and the keyboard reaches the chosen row first', () => {
    document.cookie = localeCookie('es');
    setLanguages(['fr-CA', 'de']);
    load();
    const order = ['es', 'fr', 'de', 'ar', 'en', 'is', 'pt', 'pt-PT'];
    type('deu');
    expect(visibleTags()).toEqual(['de']);
    type('');
    expect(visibleTags()).toEqual(order);
    search().focus();
    press(search(), 'ArrowDown');
    expect(document.activeElement).toBe(link('es'));
    press(link('es'), 'ArrowDown');
    expect(document.activeElement).toBe(link('fr'));
    type('zzz');
    search().focus();
    press(search(), 'Escape');
    q('[popovertarget="languages"]').click();
    expect(visibleTags()).toEqual(order);
    expect(shownOrder).toEqual(order);
    search().focus();
    press(search(), 'ArrowDown');
    expect(document.activeElement).toBe(link('es'));
  });

  it('finds the locale cookie behind another cookie', () => {
    // A cookie on a longer path is sent first, so the other cookie leads the string.
    const before = location.href;
    history.pushState(null, '', '/en/');
    try {
      document.cookie = localeCookie('es');
      document.cookie = 'lang-offer=1; Path=/en';
      expect(document.cookie).toBe('lang-offer=1; locale=es');
      setLanguages(['fr-CA', 'de']);
      load();
      expect(visibleTags()).toEqual(['es', 'fr', 'de', 'ar', 'en', 'is', 'pt', 'pt-PT']);
    } finally {
      document.cookie = 'lang-offer=; Path=/en; Max-Age=0';
      history.pushState(null, '', before);
    }
  });

  it('takes the first of two locale cookies, as the browser sends the one on the longer path first', () => {
    const before = location.href;
    history.pushState(null, '', '/en/');
    try {
      document.cookie = localeCookie('es');
      document.cookie = 'locale=is; Path=/en';
      expect(document.cookie).toBe('locale=is; locale=es');
      setLanguages(['fr-CA', 'de']);
      load();
      expect(visibleTags()).toEqual(['is', 'fr', 'de', 'ar', 'en', 'es', 'pt', 'pt-PT']);
    } finally {
      document.cookie = 'locale=; Path=/en; Max-Age=0';
      history.pushState(null, '', before);
    }
  });

  it('ranks the chosen row first within a search rank group', () => {
    document.cookie = localeCookie('pt-PT');
    load();
    type('portugu');
    expect(visibleTags()).toEqual(['pt-PT', 'pt']);
  });

  it.each([
    ['a near tag no row is: pt-BR with pt shipped', 'locale=pt-BR'],
    ['a pseudo-locale', 'locale=en-XA'],
    ['a malformed percent-encoding', 'locale=%E0'],
    ['a percent-encoded tag: pt%2DPT', 'locale=pt%2DPT'],
    ['an empty value', 'locale='],
    ['a cookie whose name only ends in locale', 'xlocale=es'],
  ])('keeps the browser-languages-first order under %s', (_, cookie) => {
    document.cookie = `${cookie}; Path=/`;
    setLanguages(['fr-CA', 'pt-BR']);
    load();
    expect(visibleTags()).toEqual(['fr', 'pt', 'ar', 'de', 'en', 'es', 'is', 'pt-PT']);
    expect(suggestedTags()).toEqual(['fr', 'pt']);
  });

  it.each([
    [
      'a row that is no browser language',
      'es',
      ['es', 'fr', 'de', 'ar', 'en', 'is', 'pt', 'pt-PT'],
      ['es', 'fr', 'de'],
    ],
    ['a browser-language row', 'fr', ['fr', 'de', 'ar', 'en', 'es', 'is', 'pt', 'pt-PT'], ['fr', 'de']],
  ])(
    'orders by the cookie as it is when the picker opens, and a cleared search restores that order, the old choice previously %s',
    (_, before, oldOrder, oldMarks) => {
      setLanguages(['fr-CA', 'de']);
      document.cookie = localeCookie(before);
      load();
      expect(visibleTags()).toEqual(oldOrder);
      expect(suggestedTags()).toEqual(oldMarks);
      dismiss();
      // Chosen in another tab, or before a Back that restored this page: the next open leads with it.
      document.cookie = localeCookie('is');
      q('[popovertarget="languages"]').click();
      const order = ['is', 'fr', 'de', 'ar', 'en', 'es', 'pt', 'pt-PT'];
      expect(visibleTags()).toEqual(order);
      // No frame shows the old order: the rows moved before the picker showed.
      expect(shownOrder).toEqual(order);
      expect(suggestedTags()).toEqual(['is', 'fr', 'de']);
      // Search ranks the order set at this open, so clearing it brings that order back.
      type('deu');
      expect(visibleTags()).toEqual(['de']);
      type('');
      expect(visibleTags()).toEqual(order);
    },
  );

  it('leads with a cookie written after load at the first open', () => {
    setLanguages(['fr-CA', 'de']);
    load('en', { open: false });
    document.cookie = localeCookie('pt-PT');
    q('[popovertarget="languages"]').click();
    const order = ['pt-PT', 'fr', 'de', 'ar', 'en', 'es', 'is', 'pt'];
    expect(shownOrder).toEqual(order);
    expect(visibleTags()).toEqual(order);
    expect(suggestedTags()).toEqual(['pt-PT', 'fr', 'de']);
  });
});

describe('the offer', () => {
  it('fetches the strings for a matched language other than the page’s, fills the line and shows it', async () => {
    setLanguages(['de-AT', 'en']);
    load();
    const offer = q('[data-lang-offer]');
    expect(offer.getAttribute('aria-busy')).toBe('true');
    await settle();
    expect(fetched).toEqual(['/i18n/offer/de.json']);
    expect(offer.hasAttribute('aria-busy')).toBe(false);
    expect(offer.hidden).toBe(false);
    expect(q('[data-lang-offer-line]').textContent).toBe(OFFER_STRINGS.line);
    const offerLink = q<HTMLAnchorElement>('[data-lang-offer-link]');
    expect(offerLink.textContent).toBe(OFFER_STRINGS.link);
    expect(offerLink.getAttribute('href')).toBe(link('de').href);
    expect(offerLink.getAttribute('hreflang')).toBe('de');
    expect(q('[data-lang-offer-close]').getAttribute('aria-label')).toBe(OFFER_STRINGS.close);
  });

  it('carries the offered language’s lang and dir, taken from its row', async () => {
    setLanguages(['ar-EG']);
    load();
    await settle();
    const offer = q('[data-lang-offer]');
    expect(fetched).toEqual(['/i18n/offer/ar.json']);
    expect(offer.getAttribute('lang')).toBe('ar');
    expect(offer.getAttribute('dir')).toBe('rtl');
  });

  it('writes the locale cookie from its link and the lang-offer cookie from close, which hides it', async () => {
    setLanguages(['de']);
    load();
    await settle();
    const offerLink = q<HTMLAnchorElement>('[data-lang-offer-link]');
    offerLink.addEventListener('click', (event) => event.preventDefault());
    offerLink.click();
    expect(document.cookie).toBe('locale=de');
    clearCookies();
    q('[data-lang-offer-close]').click();
    expect(document.cookie).toBe('lang-offer=1');
    expect(q('[data-lang-offer]').hidden).toBe(true);
    expect(OFFER_DISMISSED_COOKIE).toBe('lang-offer=1; Path=/; Max-Age=31536000; SameSite=Lax');
  });

  it.each([
    ['a stored choice', ['de'], 'en', 'locale=fr'],
    ['a dismissal', ['de'], 'en', 'lang-offer=1'],
    ['the page’s own language', ['en-GB', 'de'], 'en', ''],
    ['a variant of the page’s language: pt-PT on a pt page', ['pt-PT'], 'pt', ''],
    ['a variant of the page’s language: pt on a pt-PT page', ['pt'], 'pt-PT', ''],
    ['no match', ['xx', 'tlh'], 'en', ''],
  ])('fetches nothing with %s', async (_, languages, page, cookie) => {
    if (cookie !== '') document.cookie = `${cookie}; Path=/`;
    setLanguages(languages);
    load(page);
    await settle();
    expect(fetched).toEqual([]);
    expect(q('[data-lang-offer]').hidden).toBe(true);
  });

  it('fetches nothing when no row links the match', async () => {
    setLanguages(['de']);
    load('en', {}, () => link('de').closest('li')!.remove());
    await settle();
    expect(fetched).toEqual([]);
    expect(q('[data-lang-offer]').hidden).toBe(true);
  });

  it.each([
    ['a 404', () => Promise.resolve(new Response('<html>Not found</html>', { status: 404 }))],
    [
      'an error status with a JSON body',
      () => Promise.resolve(new Response(JSON.stringify(OFFER_STRINGS), { status: 404 })),
    ],
    ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html></html>'))],
  ])('shows nothing after %s', async (_, failure) => {
    answer = failure;
    setLanguages(['de']);
    load();
    await settle();
    expect(fetched).toHaveLength(1);
    expect(q('[data-lang-offer]').hidden).toBe(true);
    expect(q('[data-lang-offer]').hasAttribute('aria-busy')).toBe(false);
  });

  it('is optional: a page without the offer binds the picker and fetches nothing', async () => {
    setLanguages(['de']);
    load('en', { offer: false });
    await settle();
    expect(fetched).toEqual([]);
    expect(visibleTags()[0]).toBe('de');
  });
});
