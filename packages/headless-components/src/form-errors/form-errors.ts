/**
 * Shows each field's own message when people send a form with mistakes, in place of the browser's bubble.
 *
 * Expects this HTML:
 *
 * ```html
 * <form>
 *   <label for="name">Name</label>
 *   <input id="name" name="name" required aria-errormessage="name-error" data-error="Enter a name." />
 *   <p id="name-error" hidden></p>
 *   <button>Save</button>
 * </form>
 * ```
 */
export function attachFormErrors(form: HTMLFormElement): void {
  if (done.has(form)) return;
  done.add(form);
  // Otherwise the browser shows its bubble and sends no `submit`.
  form.noValidate = true;

  // Before the form's own listeners, which then only see a form without mistakes.
  form.addEventListener(
    'submit',
    (event) => {
      if (event.submitter?.hasAttribute('formnovalidate')) return;
      const controls = [...form.elements].filter(isControl);
      const wrong = controls.filter((control) => !control.checkValidity());
      for (const control of controls) {
        if (wrong.includes(control)) show(control);
        else hide(control);
      }
      const first = wrong[0];
      if (!first) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const message = messageOf(first);
      // Never a form that does nothing: the browser's bubble stands in for a missing message.
      if (!message) first.reportValidity();
      // A screen reader reads the message with the field it moves to. Where the focus already is, it needs an alert.
      else if (first === document.activeElement) message.setAttribute('role', 'alert');
      else first.focus();
    },
    { capture: true },
  );

  // Not at the first letter: people still need to read what is wrong while they correct it.
  form.addEventListener('input', ({ target }) => {
    if (isControl(target) && target.validity.valid) hide(target);
  });
  form.addEventListener('reset', () => {
    for (const control of [...form.elements].filter(isControl)) hide(control);
  });
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const done = new WeakSet<HTMLFormElement>();

const isControl = (target: EventTarget | null): target is Control =>
  target instanceof HTMLInputElement ||
  target instanceof HTMLSelectElement ||
  target instanceof HTMLTextAreaElement;

/** What has the message: the field, or for radio buttons, which can't have one, the group around them. */
const ownerOf = (control: Control): HTMLElement =>
  (control.type === 'radio' && control.closest<HTMLElement>('[role="radiogroup"]')) || control;

const messageOf = (control: Control) =>
  document.getElementById(ownerOf(control).getAttribute('aria-errormessage') ?? '');

function show(control: Control): void {
  const message = messageOf(control);
  if (!message) return;
  const owner = ownerOf(control);
  if (owner.dataset['error']) message.textContent = owner.dataset['error'];
  message.hidden = false;
  owner.setAttribute('aria-invalid', 'true');
  // Few screen readers read `aria-errormessage` yet.
  describe(owner, [...descriptionsOf(owner, message.id), message.id]);
}

function hide(control: Control): void {
  const message = messageOf(control);
  if (!message) return;
  const owner = ownerOf(control);
  message.hidden = true;
  message.removeAttribute('role');
  owner.removeAttribute('aria-invalid');
  describe(owner, descriptionsOf(owner, message.id));
}

/** The ids in `aria-describedby`, without the message's. */
const descriptionsOf = (owner: HTMLElement, messageId: string) =>
  (owner.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter((id) => id && id !== messageId);

function describe(owner: HTMLElement, ids: string[]): void {
  if (ids.length > 0) owner.setAttribute('aria-describedby', ids.join(' '));
  else owner.removeAttribute('aria-describedby');
}
