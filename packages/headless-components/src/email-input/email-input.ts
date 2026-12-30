/**
 * Shows an email address the way it is saved while people type, paste or let the browser fill it in: small letters, no
 * spaces.
 *
 * Expects this HTML. Not `type="email"`: there a script can't keep the cursor in its place.
 *
 * ```html
 * <input type="text" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false"
 *   pattern="[^@\s]+@[^@\s]+\.[^@\s]+" />
 * ```
 */
export function attachEmailInput(input: HTMLInputElement): void {
  if (input.type !== 'text') {
    throw new Error('attachEmailInput: the field must be type="text", with inputmode="email"');
  }
  if (done.has(input)) return;
  done.add(input);

  // What people typed before the script came.
  correct(input);
  // Before the field's other listeners, which then all read the corrected address.
  input.addEventListener(
    'input',
    (event) => {
      // A keyboard that is still putting a letter together isn't interrupted.
      if (!(event instanceof InputEvent && event.isComposing)) correct(input);
    },
    { capture: true },
  );
  input.addEventListener('compositionend', () => {
    if (correct(input)) input.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
}

const done = new WeakSet<HTMLInputElement>();

const saved = (text: string) => text.toLowerCase().replace(/\s/g, '');

/** Tells whether there was something to correct. */
function correct(input: HTMLInputElement): boolean {
  const { value, selectionStart } = input;
  if (value === saved(value)) return false;
  const cursor = saved(value.slice(0, selectionStart ?? value.length)).length;
  input.value = saved(value);
  // Only while people type here: in some browsers it also moves the focus to the field.
  if (input === document.activeElement) input.setSelectionRange(cursor, cursor);
  return true;
}
