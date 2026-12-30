/** Nothing: it is saved. A text: it isn't, and this is what to do. `false`: not yet, the page goes on with it. */
export type SaveResult = undefined | string | false;

export interface EditInPlaceOptions {
  /** Saves a new value, without extra spaces or line breaks. While it runs, the field stays open and can't be changed. */
  save: (value: string) => SaveResult | Promise<SaveResult>;
}

export interface EditInPlace {
  /** Shows a value that changed elsewhere, or that counts only now. */
  set: (value: string) => void;
}

/**
 * One small value that people change where it stands: Enter or a click elsewhere saves, Escape goes back.
 *
 * Expects this HTML:
 *
 * ```html
 * <span>
 *   <button type="button"><span data-value>Acme</span></button>
 *   <input hidden value="Acme" aria-label="Name" required data-error="Enter a name." />
 *   <span hidden role="alert"></span>
 * </span>
 * ```
 */
export function attachEditInPlace(root: HTMLElement, { save }: EditInPlaceOptions): EditInPlace {
  const before = done.get(root);
  if (before) return before;

  const button = root.querySelector('button');
  const shown = button?.querySelector<HTMLElement>('[data-value]');
  const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  const message = root.querySelector<HTMLElement>('[role="alert"]');
  if (!button || !shown || !field || !message) {
    throw new Error(
      'attachEditInPlace: needs a button with [data-value], an input or textarea, and [role="alert"]',
    );
  }

  // Not `value`: after a reload, Firefox fills in what people had typed.
  let saved = field.defaultValue;
  let state: 'closed' | 'open' | 'saving' = 'closed';
  let tick: number | undefined;
  message.id ||= `edit-in-place-${++count}`;
  field.setAttribute(
    'aria-describedby',
    `${field.getAttribute('aria-describedby') ?? ''} ${message.id}`.trim(),
  );

  const set = (value: string) => {
    saved = value;
    shown.textContent = value || (shown.dataset['empty'] ?? '');
    shown.toggleAttribute('data-is-empty', !value);
  };

  const say = (text: string) => {
    message.textContent = text;
    message.hidden = !text;
    if (text) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  };

  const close = () => {
    state = 'closed';
    say('');
    button.hidden = false;
    // Only from the field: people who clicked elsewhere stay there.
    if (field === document.activeElement) {
      button.focus();
      rest(root);
    }
    field.hidden = true;
  };

  const finish = async () => {
    if (state !== 'open') return;
    const value = field.value.trim().replace(/\s+/g, ' ');
    field.value = value;
    if (value === saved) {
      close();
      return;
    }
    if (!field.checkValidity()) {
      say(field.dataset['error'] ?? field.validationMessage);
      return;
    }
    state = 'saving';
    try {
      let result = save(value);
      if (result instanceof Promise) {
        field.readOnly = true;
        root.setAttribute('aria-busy', 'true');
        result = await result;
      }
      if (typeof result === 'string') {
        say(result);
        return;
      }
      if (result !== false) set(value);
      close();
      if (result === false) return;
      root.dataset['saved'] = '';
      clearTimeout(tick);
      tick = window.setTimeout(() => delete root.dataset['saved'], 2000);
    } finally {
      // Also when `save` throws: what people typed stays, and they can try again.
      if (state === 'saving') state = 'open';
      field.readOnly = false;
      root.removeAttribute('aria-busy');
    }
  };

  button.addEventListener('click', () => {
    state = 'open';
    field.value = saved;
    button.hidden = true;
    field.hidden = false;
    field.focus();
    field.select();
  });
  root.addEventListener('input', () => {
    say('');
  });
  root.addEventListener('keydown', (event) => {
    if (event.target !== field || event.isComposing) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    // Neither sends the form around it, nor closes the dialog.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Enter') void finish();
    else if (state === 'open') close();
  });
  root.addEventListener('focusout', ({ target }) => {
    // When people only go to another window, the field keeps the focus.
    if (target === field && field !== document.activeElement) void finish();
  });

  const edit = { set };
  done.set(root, edit);
  return edit;
}

const done = new WeakMap<HTMLElement, EditInPlace>();
let count = 0;

/**
 * Marks that people have just finished here, so that the value can be plain text again although focus and mouse are still on
 * it. The next key ends it. Once the mouse moves, only the focus is left to hide.
 */
function rest(root: HTMLElement): void {
  root.dataset['rest'] = 'still';
  const until = new AbortController();
  const { signal } = until;
  const end = () => {
    delete root.dataset['rest'];
    until.abort();
  };
  document.addEventListener('pointermove', () => (root.dataset['rest'] = 'moved'), { signal });
  document.addEventListener('keydown', end, { signal });
  root.addEventListener('focusout', end, { signal });
}
