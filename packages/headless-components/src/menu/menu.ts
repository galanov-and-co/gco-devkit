/**
 * A menu of actions, with or without submenus, on the browser's popover.
 *
 * Expects this HTML, and `menu.css` for the position:
 *
 * ```html
 * <button type="button" popovertarget="actions">Actions</button>
 * <div id="actions" popover role="menu" aria-label="Actions">
 *   <button type="button" role="menuitem" tabindex="-1">Rename</button>
 *   <button type="button" role="menuitem" tabindex="-1" popovertarget="move">Move to</button>
 *   <div id="move" popover role="menu" aria-label="Move to">…</div>
 * </div>
 * ```
 */
export function attachMenu(trigger: HTMLElement): void {
  const root = menuOf(trigger);
  if (!root) throw new Error('attachMenu: popovertarget must name the menu that the button opens');
  if (done.has(trigger)) return;

  const openers = new Map([[root, trigger]]);
  for (const item of root.querySelectorAll<HTMLElement>('[popovertarget]')) {
    const submenu = menuOf(item);
    if (!submenu) throw new Error(`menu: no menu for "${item.textContent.trim()}"`);
    openers.set(submenu, item);
  }
  done.add(trigger);

  for (const [target, opener] of openers) {
    opener.setAttribute('aria-haspopup', 'menu');
    opener.setAttribute('aria-expanded', 'false');
    target.addEventListener('toggle', () => {
      opener.setAttribute('aria-expanded', String(isOpen(target)));
    });
    // A click between two items keeps the focus, and with it the keyboard, in the menu.
    target.tabIndex = -1;
  }

  const open = (opener: HTMLElement, target: HTMLElement, moveFocus: boolean) => {
    if (!isOpen(target)) target.showPopover({ source: opener });
    if (moveFocus) itemsOf(target)[0]?.focus();
  };

  const close = (target: HTMLElement) => {
    target.hidePopover();
    openers.get(target)?.focus();
  };

  const focusItem = (item: HTMLElement | undefined, { scroll = true } = {}) => {
    if (!item) return;
    item.focus({ preventScroll: true });
    // Firefox's own scroll on focus leaves an item half hidden.
    if (scroll) item.scrollIntoView({ block: 'nearest' });
    openSubmenuBeside(item)?.hidePopover();
  };

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    if (isOpen(root)) close(root);
    else open(trigger, root, true);
  });
  trigger.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown') return;
    event.preventDefault();
    open(trigger, root, true);
  });

  let hovered: HTMLElement | undefined;
  let hoverTimer: ReturnType<typeof setTimeout> | undefined;
  let from = { x: 0, y: 0 };
  const stopHover = () => {
    clearTimeout(hoverTimer);
    hovered = undefined;
  };
  root.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse') return;
    const to = { x: event.clientX, y: event.clientY };
    // WebKit sends this for a resting mouse too, when the list scrolls under it.
    if (to.x === from.x && to.y === from.y) return;
    const item = itemAt(event);
    if (!item) stopHover();
    else {
      const submenu = openSubmenuBeside(item);
      // On its way to an open submenu the pointer may cross other items: they wait until it stops or turns away.
      if (item !== hovered || (submenu && headsFor(submenu, from, to))) {
        clearTimeout(hoverTimer);
        hovered = item;
        hoverTimer = setTimeout(() => {
          if (!item.isConnected) return;
          focusItem(item, { scroll: false });
          const own = menuOf(item);
          if (own) open(item, own, false);
        }, HOVER_DELAY);
      }
    }
    from = to;
  });
  root.addEventListener('pointerleave', stopHover);
  root.addEventListener('beforetoggle', stopHover);

  // Before the item's own listener: what that opens or focuses then finds the menu closed and the focus on the button.
  root.addEventListener(
    'click',
    (event) => {
      const item = itemAt(event);
      if (!item) return;
      clearTimeout(hoverTimer);
      const submenu = menuOf(item);
      if (submenu) {
        event.preventDefault();
        open(item, submenu, true);
      } else close(root);
    },
    true,
  );

  let typed = '';
  let typedTimer: ReturnType<typeof setTimeout> | undefined;
  const findTyped = (key: string, items: HTMLElement[], at: number) => {
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => (typed = ''), 500);
    typed += key;
    // The same letter again and again goes from one match to the next.
    const text = typed.replaceAll(key, '') === '' ? key : typed;
    const start = text === key ? at + 1 : Math.max(at, 0);
    return [...items.slice(start), ...items.slice(0, start)].find((item) =>
      item.textContent.trim().toLocaleLowerCase().startsWith(text),
    );
  };

  root.addEventListener('keydown', (event) => {
    stopHover();
    const current = (event.target as Element).closest<HTMLElement>('[role=menu]') ?? root;
    const items = itemsOf(current);
    const at = items.indexOf(document.activeElement as HTMLElement);
    const submenu = menuOf(items[at]);
    const rtl = getComputedStyle(root).direction === 'rtl';
    const [inward, outward] = rtl ? ['ArrowLeft', 'ArrowRight'] : ['ArrowRight', 'ArrowLeft'];
    const { key } = event;

    if (key === 'Tab') {
      // Not prevented: the browser moves on from the button.
      close(root);
      return;
    }
    if (key === 'ArrowDown') focusItem(items[(at + 1) % items.length]);
    else if (key === 'ArrowUp') focusItem(items.at(at < 0 ? -1 : at - 1));
    else if (key === 'Home') focusItem(items[0]);
    else if (key === 'End') focusItem(items.at(-1));
    else if (key === inward && submenu) open(items[at]!, submenu, true);
    else if (key === 'Escape' || (key === outward && current !== root)) close(current);
    else if (key === ' ' && !typed) {
      // The browser presses a button on Space, but nothing else.
      if (items[at]?.localName === 'button') return;
      items[at]?.click();
    } else if ([...key].length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)
      focusItem(findTyped(key.toLocaleLowerCase(), items, at));
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
}

/** The buttons that have their menu. */
const done = new WeakSet<HTMLElement>();

/** Milliseconds the pointer rests on an item before the item takes effect. */
const HOVER_DELAY = 120;

const ITEM = '[role=menuitem]:not(:disabled)';

const isOpen = (menu: HTMLElement) => menu.matches(':popover-open');

const itemAt = (event: Event) => (event.target as Element).closest<HTMLElement>(ITEM);

/** The items of this menu, without those of its submenus. */
const itemsOf = (menu: HTMLElement) =>
  [...menu.querySelectorAll<HTMLElement>(ITEM)].filter(
    (item) => item.closest('[role=menu]') === menu,
  );

/** The menu that a button or an item opens. */
function menuOf(opener: HTMLElement | undefined): HTMLElement | null {
  const id = opener?.getAttribute('popovertarget');
  return id ? document.getElementById(id) : null;
}

/** The open submenu of another item in the same menu. */
function openSubmenuBeside(item: HTMLElement): HTMLElement | undefined {
  const siblings = itemsOf(item.closest<HTMLElement>('[role=menu]')!);
  return (
    siblings
      .filter((other) => other !== item)
      .map(menuOf)
      .find((submenu) => submenu !== null && isOpen(submenu)) ?? undefined
  );
}

interface Point {
  x: number;
  y: number;
}

/** Whether a pointer that moved between two points would meet the menu's near side if it went straight on. */
function headsFor(menu: HTMLElement, from: Point, to: Point): boolean {
  const { left, right, top, bottom } = menu.getBoundingClientRect();
  const side = to.x < left ? left : right;
  const steps = (side - to.x) / (to.x - from.x);
  const y = to.y + steps * (to.y - from.y);
  return steps >= 0 && y >= top && y <= bottom;
}
