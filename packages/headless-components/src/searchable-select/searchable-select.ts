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
    let found = false;
    for (const option of list.querySelectorAll<HTMLElement>('[role=option]')) {
      const text = plain(option.textContent);
      option.hidden = !words.every((word) => text.includes(word));
      found ||= !option.hidden;
    }
    if (status) status.textContent = found ? '' : (status.dataset['nothing'] ?? '');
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
      filter();
      const chosen = list.querySelector<HTMLElement>(CHOSEN);
      if (chosen) {
        highlight(chosen);
        chosen.scrollIntoView({ block: 'nearest' });
      }
      open();
    });
  });

  button.addEventListener('pointerdown', ({ pointerType }) => (touch = pointerType === 'touch'));
  button.addEventListener('keydown', (event) => {
    touch = false;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') event.preventDefault();
    // Not prevented: the browser writes the letter into the search.
    else if ([...key].length > 1 || key === ' ' || event.ctrlKey || event.metaKey || event.altKey)
      return;
    open();
  });

  // On the popover, so after the combobox's own listeners. Nothing of the search reaches a form around it.
  popup.addEventListener('input', (event) => {
    event.stopPropagation();
    filter();
    combobox.clearSelection();
    list.scrollTop = 0;
    if (search.value.trim()) combobox.navigate(1);
  });
  popup.addEventListener('change', (event) => {
    event.stopPropagation();
  });
  popup.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
    // Not prevented: the browser moves on from the button.
    else if (event.key === 'Tab') close();
    else if (event.key === 'Escape') {
      // Neither empties the search first nor closes a dialog around it.
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  });

  let from = { x: 0, y: 0 };
  list.addEventListener('pointermove', ({ pointerType, clientX: x, clientY: y, target }) => {
    // WebKit sends this for a resting mouse too, when the list scrolls under it.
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
}

/** The buttons that have their list. */
const done = new WeakSet<HTMLElement>();

const CHOSEN = '[role=option][aria-current=true]';

/** Small letters without accents, so that "sao" finds "São". */
const plain = (text: string) =>
  text
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
    .trim();
