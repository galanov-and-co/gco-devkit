/**
 * What came of an action, over the page and at the control that started it. It goes with the next click anywhere, and with
 * Escape. If the control is out of sight by then, it stands at the bottom of the window.
 *
 * Expects this HTML, and `message-at-control.css` for the position:
 *
 * ```html
 * <button type="button">Save</button>
 * <div popover role="alert" data-message-at-control>Not saved. <button type="button">Try again</button></div>
 * ```
 *
 * The page opens it with `message.showPopover({ source: button })`.
 */
export function attachMessageAtControl(message: HTMLElement): void {
  if (done.has(message)) return;
  done.add(message);

  // Elsewhere, also from the keyboard, it goes before the page can open it again.
  const elsewhere = ({ target }: Event) => {
    if (target instanceof Node && !message.contains(target)) message.hidePopover();
  };
  // At once, because one `toggle` can stand for closing and opening again.
  message.addEventListener('beforetoggle', ({ newState }) => {
    if (newState === 'open') {
      delete message.dataset['away'];
      document.addEventListener('click', elsewhere, { capture: true });
    } else {
      document.removeEventListener('click', elsewhere, { capture: true });
    }
  });
  message.addEventListener('toggle', () => {
    const { top, bottom } = message.getBoundingClientRect();
    if (top < 0 || bottom > window.innerHeight) message.dataset['away'] = '';
  });
  // In it, a button does its own work first.
  message.addEventListener('click', () => {
    message.hidePopover();
  });
}

const done = new WeakSet<HTMLElement>();
