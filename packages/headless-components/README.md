# @galanov-and-co/headless-components

Components that only behave: keyboard, focus, touch, right-to-left and what a screen reader hears. They have no
colours, spacing or text, so any UI library or plain CSS can style them. Each component is its own import, so a page
loads only what it uses.

| Component | Import                                     | Use it for                                  | Compressed |
| --------- | ------------------------------------------ | ------------------------------------------- | ---------- |
| Menu      | `@galanov-and-co/headless-components/menu` | A list of actions, with or without submenus | 1.5 KB     |

## Menu

Write the HTML, load the position styles, and hand the button to `attachMenu`:

```html
<button type="button" popovertarget="actions">Actions</button>
<div id="actions" popover role="menu" aria-label="Actions">
  <button type="button" role="menuitem" tabindex="-1">Rename</button>
  <button type="button" role="menuitem" tabindex="-1" disabled>Duplicate</button>
  <button type="button" role="menuitem" tabindex="-1" popovertarget="move">Move to</button>
  <div id="move" popover role="menu" aria-label="Move to">
    <button type="button" role="menuitem" tabindex="-1">Inbox</button>
    <a role="menuitem" tabindex="-1" href="/archive">Archive</a>
  </div>
</div>
```

```ts
import { attachMenu } from '@galanov-and-co/headless-components/menu';
import '@galanov-and-co/headless-components/menu.css';

attachMenu(document.querySelector('[popovertarget="actions"]')!);
```

- Call it after the menu's HTML is on the page, submenus included. It throws if a `popovertarget` names no menu. A
  second call for the same button does nothing.
- Don't remove items while the menu is open.
- An item's action is its own `click` listener or its link. The menu closes first and gives the focus back to the button,
  so your action can move it, or open a dialog that returns it there.
- A click outside closes the menu too. On empty space it leaves the focus on the page, as such a click always does.
- It adds `aria-haspopup` and `aria-expanded`. Style an open item with `[aria-expanded='true']`, and the current one
  with `:focus`: hovering moves the focus too.
- Set `dir="rtl"` on the page (the `html` element), and the menu opens and moves the other way.
- To choose a value, use a `select` instead. For a list of links, use a `nav`.

In a UI library that `create-gco-app` made, import the styles in its style sheet with
`@import '@galanov-and-co/headless-components/menu.css' layer(vendor);`, so that your own always win. Anywhere else: the
position styles are in the cascade layer `headless`. Your unlayered styles win over them; if yours are in layers,
declare `headless` first.

A browser without CSS anchor positioning (Firefox before 147) doesn't place the menu beside its button; everything else
works.

## Develop

```bash
pnpm storybook      # every state of every component, as plain HTML
pnpm test:e2e       # Chromium, Firefox and WebKit, left-to-right and right-to-left
pnpm quality:local  # everything
```

For another component: a folder in `src/` with its script, styles, stories and tests, and an entry in `exports`. Don't
set `sideEffects` in `package.json`: with it a build can drop the styles.
