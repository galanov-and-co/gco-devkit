/**
 * Lists below a text field what people may mean while they type. They choose one, or go on typing something new. On the
 * browser's popover, `@github/combobox-nav` and `search-while-typing`.
 *
 * Expects this HTML. The template is one suggestion; it is copied for each:
 *
 * ```html
 * <input aria-controls="people" aria-label="Email" autocomplete="off" />
 * <ul id="people" popover="manual" role="listbox" aria-label="People">
 *   <template>
 *     <li role="option"><span data-value></span> <span data-note></span></li>
 *   </template>
 * </ul>
 * ```
 */
import Combobox from '@github/combobox-nav';

import {
  searchWhileTyping,
  type SearchWhileTypingOptions,
} from '../search-while-typing/search-while-typing.js';

export interface Suggestion {
  /** What the field gets. */
  value: string;
  /** What helps to recognise it, such as a person's name. */
  note?: string;
}

export type SuggestionsOptions = Omit<SearchWhileTypingOptions<Suggestion>, 'onfound'>;

/** As many as fit above a phone's keyboard. */
const MOST = 5;

export function attachSuggestions(input: HTMLInputElement, options: SuggestionsOptions): void {
  if (done.has(input)) return;
  const list = document.getElementById(input.getAttribute('aria-controls') ?? '');
  const template = list?.querySelector('template')?.content.firstElementChild;
  if (!list || !template) {
    throw new Error('attachSuggestions: aria-controls must name a list with a template');
  }
  done.add(input);
  // Without this the browser can't place the list. Typing the whole text always works.
  if (!CSS.supports('position-area', 'block-end')) return;
  const combobox = new Combobox(input, list, { tabInsertsSuggestions: false });

  /** Where the mouse was last seen over the list. */
  let mouse: { x: number; y: number } | undefined;
  const show = (found: readonly Suggestion[]) => {
    for (const option of list.querySelectorAll('[role=option]')) option.remove();
    list.append(
      ...found.slice(0, MOST).map(({ value, note = '' }, at) => {
        const option = template.cloneNode(true) as HTMLElement;
        option.id = `${list.id}-${at}`;
        option.dataset['choice'] = value;
        option.querySelector('[data-value]')?.append(value);
        option.querySelector('[data-note]')?.append(note);
        return option;
      }),
    );
    mouse = undefined;
    // Without the focus nothing would close it, for example when the browser fills the field in.
    if (found.length === 0 || !input.matches(':focus')) {
      combobox.stop();
      list.hidePopover();
    } else {
      // It misses the end of a word that was being composed while the list closed.
      combobox.isComposing = false;
      combobox.start();
      if (!list.matches(':popover-open')) list.showPopover({ source: input });
    }
  };
  const search = searchWhileTyping<Suggestion>({
    ...options,
    onfound: (found = [], text) => {
      const [first] = found;
      // Nothing is left to choose.
      const typed = found.length === 1 && first?.value.toLowerCase() === text.toLowerCase();
      show(typed ? [] : found);
    },
    onerror: (error, text) => {
      show([]);
      options.onerror(error, text);
    },
  });
  const close = () => {
    search.stop();
    // What people chose or sent may have changed what the server finds next.
    search.forget();
    show([]);
  };

  let choosing = false;
  input.addEventListener('input', () => {
    if (!choosing) search.type(input.value);
  });
  input.addEventListener('blur', close);
  // Before the combobox's own listener, which takes the highlighted suggestion on Enter.
  input.addEventListener(
    'keydown',
    (event) => {
      // The key belongs to the word being composed. Safari sends the last one, with this code, after its end.
      if (event.isComposing || event.keyCode === 229) event.stopPropagation();
      else if (event.key === 'Escape') {
        // Closes only the list, not a dialog around it.
        if (list.matches(':popover-open')) event.preventDefault();
        close();
      }
      // Without a highlighted one, Enter sends the form as always.
      else if (event.key === 'Enter' && !input.hasAttribute('aria-activedescendant')) close();
    },
    { capture: true },
  );

  // People are choosing: the list stays as it is.
  list.addEventListener('combobox-select', search.stop);
  list.addEventListener('combobox-commit', ({ target }) => {
    input.value = (target as HTMLElement).dataset['choice'] ?? '';
    close();
    // As when the browser fills the field in. It is no reason to search again.
    choosing = true;
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    choosing = false;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

  list.addEventListener('pointerdown', search.stop);
  // The field keeps the focus.
  list.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  list.addEventListener('pointermove', ({ pointerType, clientX: x, clientY: y, target }) => {
    if (pointerType !== 'mouse') return;
    // A resting mouse highlights nothing, also when the list opens or scrolls under it.
    const moved = mouse && (mouse.x !== x || mouse.y !== y);
    mouse = { x, y };
    const option = (target as Element).closest('[role=option]');
    if (!moved || !option || option.ariaSelected === 'true') return;
    search.stop();
    combobox.clearSelection();
    option.ariaSelected = 'true';
    input.setAttribute('aria-activedescendant', option.id);
  });
}

/** The fields that have their list. */
const done = new WeakSet<HTMLInputElement>();
