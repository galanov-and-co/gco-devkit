/**
 * One language picker bound to its markup by the lean attribute contract (the package README, "Language picker"):
 * `aria-expanded` on its triggers, the chosen language and then the browser languages first, search, the keyboard
 * and the stored choice. It writes no class and reads none.
 */
import { localeCookie } from '../routing/cookie.js';
import { leanMatch } from './match.js';
import { searchLanguages } from './search.js';

/** A row as the module searches it: its link's text and `hreflang`, and the elements it moves and focuses. */
interface Row {
  readonly tag: string;
  readonly own: string;
  readonly name: string;
  readonly row: HTMLElement;
  readonly link: HTMLAnchorElement;
}

/** Binds the `[data-lang-picker]` popover `picker`. */
export function bindPicker(picker: HTMLElement, table: string): void {
  const list = picker.querySelector<HTMLElement>('[data-lang-list]')!;
  const search = picker.querySelector<HTMLInputElement>('[data-lang-search]');
  const empty = picker.querySelector<HTMLElement>('[data-lang-empty]')!;
  // A close button inside the picker names it too, and opens nothing.
  const triggers = [...document.querySelectorAll<HTMLElement>(`[popovertarget="${picker.id}"]`)].filter(
    (trigger) => !picker.contains(trigger),
  );
  let opener: HTMLElement | undefined;
  /** What the last press since the picker opened landed on, outside it. */
  let pressed: Element | undefined;
  let rows: Row[] = [...list.children].map((element) => {
    const row = element as HTMLElement;
    const link = row.querySelector<HTMLAnchorElement>('a[hreflang]')!;
    return { tag: link.hreflang, own: link.textContent, name: '', row, link };
  });

  const expanded = (open: boolean): void => {
    for (const trigger of triggers) trigger.setAttribute('aria-expanded', `${open}`);
  };
  expanded(false);
  for (const trigger of triggers) trigger.addEventListener('click', () => (opener = trigger));
  const press = ({ target }: Event): void => {
    pressed = picker.contains(target as Element) ? undefined : (target as Element);
  };
  document.addEventListener('pointerdown', press, true);
  // A key ends it: a press released inside the picker closes nothing, and the close after it is the key's.
  document.addEventListener('keydown', () => (pressed = undefined), true);

  // The rows in markup order, and the browser languages: each of the first four matched alone, the distinct hits in
  // that order.
  const markup = rows;
  const named = (tag: string | undefined): Row | undefined => markup.find((row) => row.tag === tag);
  const browser = navigator.languages.slice(0, 4).map((requested) => named(leanMatch([requested], table)));

  // The rows on screen, in their on-screen order: the keyboard walks these.
  let visible: readonly Row[] = rows;
  const show = (shown: readonly Row[]): void => {
    visible = shown;
    for (const row of rows) row.row.hidden = !shown.includes(row);
    // The shown rows go last, in rank order; the hidden ones keep no order that matters.
    list.append(...shown.map(({ row }) => row));
    empty.hidden = shown.length > 0;
  };
  // The search emptied and every row in its first order: the row the `locale` cookie names exactly, as `localeCookie`
  // wrote it from a row's `hreflang`, then the browser languages, then the rest, the moved-up rows marked. At load,
  // over any value the browser restored into the field; on every close, however it closed, so the picker always
  // opens unfiltered; and before every open, so a choice stored since, in another tab or before a Back that restored
  // this page, leads before the picker shows.
  const reset = (): void => {
    const chosen = named(/(?:^|; )locale=([^;]*)/.exec(document.cookie)?.[1]);
    const leading = [chosen, ...browser];
    for (const row of markup) row.row.toggleAttribute('data-lang-suggested', leading.includes(row));
    rows = [...new Set([...leading, ...markup])].filter((row) => row !== undefined);
    if (search !== null) search.value = '';
    show(rows);
  };
  reset();
  search?.addEventListener('input', () => show(searchLanguages(rows, search.value)));
  picker.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'open') reset();
  });
  picker.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    expanded(open);
    if (open) {
      pressed = undefined;
      return;
    }
    reset();
    // The trigger takes focus the close left nowhere: on the body, or still in the hidden picker where the browser has
    // not moved it yet. Not when the person went to another control, which WebKit does not focus on a click, or
    // selected text, which the focus change clears in WebKit.
    const { activeElement } = document;
    const control = pressed?.closest(
      'a[href],button:enabled,input:enabled,label:has(:enabled),label[for],select:enabled,summary',
    );
    const left = control ? control !== opener : pressed && getSelection()?.isCollapsed === false;
    if (!left && (activeElement === null || activeElement === document.body || picker.contains(activeElement))) {
      opener?.focus({ preventScroll: true });
    }
    opener = undefined;
  });

  list.addEventListener('click', (event) => {
    const link = (event.target as Element).closest('a');
    if (link !== null) document.cookie = localeCookie(link.hreflang);
  });

  picker.addEventListener('keydown', (event) => {
    const links = visible.map(({ link }) => link);
    const at = links.indexOf(event.target as HTMLAnchorElement);
    const { key } = event;
    let next: HTMLElement | null | undefined;
    if (key === 'Escape') {
      // Without preventDefault, a search field clears itself on the same press instead (Chromium).
      event.preventDefault();
      picker.hidePopover();
      opener?.focus();
      return;
    }
    if (key === 'ArrowDown')
      next = links[at + 1]; // from search, at is -1: the first link
    else if (key === 'ArrowUp') next = at === 0 ? search : links[at - 1];
    else if (at >= 0 && key === 'Home') next = links[0];
    else if (at >= 0 && key === 'End') next = links[links.length - 1];
    else if (
      at >= 0 &&
      search !== null &&
      key.length === 1 &&
      !(event.ctrlKey || event.metaKey || event.altKey)
    ) {
      // A printable key on a link: the character lands in the search field.
      search.value += key;
      search.dispatchEvent(new Event('input'));
      next = search;
    }
    if (next != null && (at >= 0 || event.target === search)) {
      event.preventDefault();
      next.focus();
    }
  });
}
