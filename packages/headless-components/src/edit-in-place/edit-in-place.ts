/** Nothing: it is saved. A text: it isn't, and this is what to do. `false`: not yet, the page goes on with it. */
export type SaveResult = undefined | string | false;

export interface EditInPlaceOptions {
  /** Saves a new value, without extra spaces or line breaks. While it runs, the field stays open and can't be changed. */
  save: (value: string) => SaveResult | Promise<SaveResult>;
}

export interface EditInPlace {
  /** Shows a value that changed elsewhere. */
  set: (value: string) => void;
  /**
   * Ends a further step that `save` asked for with `false`, such as a code from an email. With a value, that one counts now
   * and is confirmed like any other change. Without, the old one stays. The focus goes back to it either way,
   * unless people are changing it again.
   */
  finish: (value?: string) => void;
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

  // The saved value is `field.defaultValue`, because Firefox fills `value` with what people had typed before a reload.
  let state: 'closed' | 'open' | 'saving' = 'closed';
  let tick: number | undefined;
  message.id ||= `edit-in-place-${++count}`;
  field.setAttribute(
    'aria-describedby',
    `${field.getAttribute('aria-describedby') ?? ''} ${message.id}`.trim(),
  );

  const set = (value: string) => {
    field.defaultValue = value;
    if (state === 'closed') field.value = value;
    shown.textContent = value || (shown.dataset['empty'] ?? '');
    shown.toggleAttribute('data-is-empty', !value);
  };

  const say = (text: string) => {
    message.textContent = text;
    message.hidden = !text;
    if (text) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  };

  const goBack = () => {
    button.focus();
    rest(root);
  };

  const confirm = () => {
    root.dataset['saved'] = '';
    clearTimeout(tick);
    tick = window.setTimeout(() => delete root.dataset['saved'], 2000);
  };

  const close = () => {
    state = 'closed';
    say('');
    // Also in the hidden field: a form around it checks and sends it.
    field.value = field.defaultValue;
    button.hidden = false;
    // Only from the field: people who clicked elsewhere stay there.
    if (field === document.activeElement) goBack();
    field.hidden = true;
  };

  const submit = async () => {
    if (state !== 'open') return;
    const value = tidy(field.value);
    // Only when it differs: the browser checks the length of what people typed, not of what a script wrote.
    if (field.value !== value) field.value = value;
    if (value === tidy(field.defaultValue)) {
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
      if (result !== false) confirm();
    } finally {
      // Also when `save` throws: what people typed stays, and they can try again.
      if (state === 'saving') state = 'open';
      field.readOnly = false;
      root.removeAttribute('aria-busy');
    }
  };

  button.addEventListener('click', () => {
    state = 'open';
    field.value = field.defaultValue;
    button.hidden = true;
    field.hidden = false;
    field.focus();
    field.select();
  });
  root.addEventListener('input', () => {
    say('');
  });
  root.addEventListener('keydown', (event) => {
    // Holding Enter opens or saves once.
    if (event.repeat && event.key === 'Enter') event.preventDefault();
    // 229 is a key for the input method, also in a Safari that says too early that the word is finished.
    else if (event.target === field && !event.isComposing && event.keyCode !== 229) press(event);
  });
  const press = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    // Neither sends the form around it, nor closes the dialog.
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Enter') void submit();
    else if (state === 'open') close();
  };
  const leave = () => {
    // The click that leaves the field comes first: closing moves what stands beside it.
    if (pointerIsDown) setTimeout(leave);
    // When people only go to another window, the field keeps the focus.
    else if (root.isConnected && field !== document.activeElement) void submit();
  };
  root.addEventListener('focusout', ({ target }) => {
    if (target === field) setTimeout(leave);
  });
  // The same function again changes nothing.
  for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
    document.addEventListener(type, watchPointer, { capture: true });
  }

  const finish = (value?: string) => {
    if (value !== undefined) set(value);
    // Open again: people are changing it once more.
    if (state !== 'closed') return;
    goBack();
    if (value !== undefined) confirm();
  };

  const edit = { set, finish };
  done.set(root, edit);
  return edit;
}

const done = new WeakMap<HTMLElement, EditInPlace>();
let count = 0;
let pointerIsDown = false;

const watchPointer = ({ type }: Event): void => {
  pointerIsDown = type === 'pointerdown';
};

const tidy = (value: string): string => value.trim().replace(/\s+/g, ' ');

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
