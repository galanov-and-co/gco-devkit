/**
 * One language picker bound to its markup by the lean attribute contract (the package README, "Language picker"):
 * `aria-expanded` on its triggers, browser languages first, search, the keyboard and the stored choice. It writes no
 * class and reads none.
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
  const triggers = document.querySelectorAll<HTMLElement>(`[popovertarget="${picker.id}"]`);
  let opener: HTMLElement | undefined;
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

  // Browser languages first: each of the first four matched alone, the distinct hits moved up in that order.
  const leading = navigator.languages
    .slice(0, 4)
    .map((requested) => rows.find(({ tag }) => tag === leanMatch([requested], table)))
    .filter((hit) => hit !== undefined);
  for (const { row } of leading) row.setAttribute('data-lang-suggested', '');
  rows = [...new Set([...leading, ...rows])];

  // The rows on screen, in their on-screen order: the keyboard walks these.
  let visible: readonly Row[] = rows;
  const show = (shown: readonly Row[]): void => {
    visible = shown;
    for (const row of rows) row.row.hidden = !shown.includes(row);
    // The shown rows go last, in rank order; the hidden ones keep no order that matters.
    list.append(...shown.map(({ row }) => row));
    empty.hidden = shown.length > 0;
  };
  // The search emptied and every row in its first order: at load, over any value the browser restored into the
  // field, and on every close, however it closed, so the picker always opens unfiltered.
  const reset = (): void => {
    if (search !== null) search.value = '';
    show(rows);
  };
  reset();
  search?.addEventListener('input', () => show(searchLanguages(rows, search.value)));
  picker.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    expanded(open);
    if (!open) reset();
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
