/**
 * One value from a long list that people can search, on the browser's popover and `@github/combobox-nav`.
 *
 * Expects this HTML; each option needs an id:
 *
 * ```html
 * <button type="button" popovertarget="roles" aria-labelledby="label value">…</button>
 * <div id="roles" popover role="dialog" aria-labelledby="label">
 *   <input type="search" aria-label="Search" autocomplete="off" />
 *   <p role="status" data-nothing="Nothing found"></p>
 *   <ul role="listbox" aria-labelledby="label">
 *     <li role="option" id="role-1" aria-current="true">Admin</li>
 *   </ul>
 * </div>
 * ```
 *
 * `onpick` gets the option that people chose, if it is another one than now. The page then moves `aria-current` to it.
 */
import Combobox from '@github/combobox-nav';

export function attachSearchableSelect(
  button: HTMLElement,
  onpick: (option: HTMLElement) => void,
): void {
  if (done.has(button)) return;
  const popup = document.getElementById(button.getAttribute('popovertarget') ?? '');
  const search = popup?.querySelector('input');
  const list = popup?.querySelector<HTMLElement>('[role=listbox]');
  if (!popup || !search || !list) {
    throw new Error(
      'attachSearchableSelect: popovertarget must name a popover with a search field and a listbox',
    );
  }
  done.add(button);
  // Its own would be one of 10,000 random ones: too few for a table with a list in every row.
  list.id ||= `${popup.id}-options`;
  const status = popup.querySelector<HTMLElement>('[role=status]');
  const combobox = new Combobox(search, list, { tabInsertsSuggestions: false });
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-expanded', 'false');
  popup.tabIndex = -1;

  const highlight = (option: HTMLElement) => {
    combobox.clearSelection();
    option.setAttribute('aria-selected', 'true');
    search.setAttribute('aria-activedescendant', option.id);
  };

  const filter = () => {
    const words = plain(search.value).split(/\s+/);
    const options = [...list.querySelectorAll<HTMLElement>('[role=option]')];
    for (const option of options) {
      const text = plain(option.textContent);
      option.hidden = !words.every((word) => text.includes(word));
    }
    const nothing = options.length > 0 && options.every(({ hidden }) => hidden);
    if (status) status.textContent = nothing ? (status.dataset['nothing'] ?? '') : '';
  };

  /** Shows what matches and highlights the first of it, or the chosen option while the search is empty. */
  const start = () => {
    filter();
    combobox.clearSelection();
    list.scrollTop = 0;
    const chosen = list.querySelector<HTMLElement>(CHOSEN);
    if (search.value.trim()) combobox.navigate(1);
    else if (chosen) {
      highlight(chosen);
      chosen.scrollIntoView({ block: 'nearest' });
    }
  };

  /** A finger would only cover half of the list with its keyboard. */
  let touch = false;
  const open = () => {
    if (!popup.matches(':popover-open')) popup.showPopover({ source: button });
    (touch ? popup : search).focus({ preventScroll: true });
  };
  const close = () => {
    popup.hidePopover();
    button.focus();
  };

  popup.addEventListener('beforetoggle', ({ newState }) => {
    button.setAttribute('aria-expanded', String(newState === 'open'));
    if (newState !== 'open') {
      combobox.stop();
      return;
    }
    search.value = '';
    combobox.start();
    // The page may write the options only now. This still comes before the browser shows them.
    requestAnimationFrame(() => {
      // Closed again, or already in use.
      if (!popup.matches(':popover-open') || search.value) return;
      start();
      open();
    });
  });

  let from = { x: 0, y: 0 };
  button.addEventListener('pointerdown', ({ pointerType, clientX: x, clientY: y }) => {
    touch = pointerType === 'touch';
    from = { x, y };
  });
  button.addEventListener('keydown', (event) => {
    touch = false;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') event.preventDefault();
    // Not prevented: the browser writes the letter into the search.
    else if (key === ' ' || !isLetter(event)) return;
    open();
  });

  // On the popover, so after the combobox's own listeners. Nothing of the search reaches a form around it.
  popup.addEventListener('input', (event) => {
    event.stopPropagation();
    start();
  });
  popup.addEventListener('change', (event) => {
    event.stopPropagation();
  });
  // The combobox takes its highlight away when a word composed of several keys is done.
  popup.addEventListener('compositionend', start);

  // Before the combobox's own listener, which takes the highlight away at every key it doesn't know.
  popup.addEventListener(
    'keydown',
    (event) => {
      const { key, target } = event;
      const takes = key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter';
      // The key belongs to the word being composed. Safari sends the last one, with this code, after its end.
      if (event.isComposing || event.keyCode === 229) event.stopPropagation();
      // Not prevented: the browser moves on from the button.
      else if (key === 'Tab') close();
      else if (key === 'Escape') {
        // Neither empties the search first nor closes a dialog around it.
        event.preventDefault();
        event.stopPropagation();
        close();
      } else if (target === search) {
        if (key === 'Enter') event.preventDefault();
        else if (!takes && !event.ctrlKey) event.stopPropagation();
      } else if (takes || isLetter(event)) {
        // The focus was on the list, after a tap or a click beside the options.
        search.focus({ preventScroll: true });
        if (!takes) return;
        event.preventDefault();
        search.dispatchEvent(new KeyboardEvent('keydown', { key }));
      }
    },
    { capture: true },
  );

  // Options that come, go or move while it is open.
  new MutationObserver(() => {
    if (!popup.matches(':popover-open')) return;
    const now = list.querySelector<HTMLElement>('[role=option][aria-selected=true]');
    filter();
    if (now && !now.hidden) highlight(now);
    else start();
  }).observe(list, { childList: true });

  list.addEventListener('pointermove', ({ pointerType, clientX: x, clientY: y, target }) => {
    // WebKit sends this for a resting mouse too, when the list opens or scrolls under it.
    if (pointerType !== 'mouse' || (x === from.x && y === from.y)) return;
    from = { x, y };
    const option = (target as Element).closest<HTMLElement>('[role=option]');
    if (option && option.getAttribute('aria-selected') !== 'true') highlight(option);
  });

  list.addEventListener('combobox-commit', ({ target }) => {
    const option = target as HTMLElement;
    close();
    if (!option.matches(CHOSEN)) onpick(option);
  });

  // Opened before this script was there: once more, now with everything.
  if (popup.matches(':popover-open')) {
    popup.hidePopover();
    open();
  }
}

/** The buttons that have their list. */
const done = new WeakSet<HTMLElement>();

const CHOSEN = '[role=option][aria-current=true]';

const isLetter = ({ key, ctrlKey, metaKey, altKey }: KeyboardEvent) =>
  [...key].length === 1 && !ctrlKey && !metaKey && !altKey;

/** Small letters without accents, so that "sao" finds "São". The same in every language of the browser. */
const plain = (text: string) =>
  text
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replaceAll(/[đıłø]/g, (letter) => WHOLE[letter] ?? letter)
    .trim();

/** Letters whose stroke or missing dot is no accent for `normalize`. */
const WHOLE: Record<string, string> = { đ: 'd', ı: 'i', ł: 'l', ø: 'o' };
