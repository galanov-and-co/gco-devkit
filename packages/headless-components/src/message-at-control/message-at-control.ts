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

  // Before the button that was pressed does its work, which may open it again.
  const close = () => {
    message.hidePopover();
  };
  // At once, because one `toggle` can stand for closing and opening again.
  message.addEventListener('beforetoggle', ({ newState }) => {
    if (newState === 'open') {
      delete message.dataset['away'];
      // Once, because a message that is taken off the page tells nobody.
      document.addEventListener('click', close, { capture: true, once: true });
    } else {
      document.removeEventListener('click', close, { capture: true });
    }
  });
  message.addEventListener('toggle', () => {
    const { top, right, bottom, left } = message.getBoundingClientRect();
    if (top < 0 || left < 0 || bottom > window.innerHeight || right > window.innerWidth) {
      message.dataset['away'] = '';
    }
  });
  // For Safari on a phone, which sends a tap on text only to an element that listens itself.
  message.addEventListener('click', close, { capture: true });
}

const done = new WeakSet<HTMLElement>();
