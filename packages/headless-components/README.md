# @galanov-and-co/headless-components

Components that only behave: keyboard, focus, touch, right-to-left and what a screen reader hears. They have no
colours, spacing or text, so any UI library or plain CSS can style them. Each component is its own import, so a page
loads only what it uses.

| Component            | Import                                                    | Use it for                                            | Compressed |
| -------------------- | --------------------------------------------------------- | ----------------------------------------------------- | ---------- |
| Menu                 | `@galanov-and-co/headless-components/menu`                | A list of actions, with or without submenus           | 1.5 KB     |
| Form errors          | `@galanov-and-co/headless-components/form-errors`         | Each field's own message when a form has mistakes     | 0.7 KB     |
| Email input          | `@galanov-and-co/headless-components/email-input`         | An email address in small letters while people type   | 0.4 KB     |
| Edit in place        | `@galanov-and-co/headless-components/edit-in-place`       | One small value that people change where it stands    | 1.2 KB     |
| Message at a control | `@galanov-and-co/headless-components/message-at-control`  | What came of an action, at the button that started it | 0.3 KB     |
| Searchable select    | `@galanov-and-co/headless-components/searchable-select`   | One value from a list too long to read through        | 2.6 KB     |
| Search while typing  | `@galanov-and-co/headless-components/search-while-typing` | When to ask a server while people type; only logic    | 0.5 KB     |
| Suggestions          | `@galanov-and-co/headless-components/suggestions`         | A text field that lists what people may mean          | 2.6 KB     |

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

## Form errors

The browser checks the fields, by its own rules such as `required`, `pattern` or `type="url"`. Write each field's message
in `data-error` and give it a hidden place:

```html
<form>
  <label for="name">Name</label>
  <input id="name" name="name" required aria-errormessage="name-error" data-error="Enter a name." />
  <p id="name-error" hidden></p>
  <button>Save</button>
  <button formnovalidate>Cancel</button>
</form>
```

```ts
import { attachFormErrors } from '@galanov-and-co/headless-components/form-errors';

attachFormErrors(document.querySelector('form')!);
```

- When people send the form, every field with a mistake shows its message, and the focus goes to the first one. Your own
  `submit` listeners run only for a form without mistakes.
- A message goes away once the browser finds nothing wrong with the field, and all of them when the form is reset.
- Radio buttons have one message for all of them: put `aria-errormessage` and `data-error` on a group around them,
  `<fieldset role="radiogroup">`.
- Style a field with a mistake with `[aria-invalid='true']`.
- For a mistake that only the server can find, send the page with the message shown: text in the message and no `hidden`,
  and on the field `aria-invalid="true"` and `aria-describedby` with the message's id.
- A field without `aria-errormessage` still gets the browser's own bubble. So does every field before the script has come.

## Email input

```html
<input
  type="text"
  inputmode="email"
  autocomplete="email"
  autocapitalize="none"
  spellcheck="false"
/>
```

```ts
import { attachEmailInput } from '@galanov-and-co/headless-components/email-input';

attachEmailInput(document.querySelector('[inputmode="email"]')!);
```

- Capital letters become small and spaces go away while people type, paste or let the browser fill the field in. The
  cursor stays in its place.
- It needs `type="text"`: in `type="email"` a script can't move the cursor. Check the address with a `pattern`, such as
  `[^@\s]+@[^@\s]+\.[^@\s]+`.

## Edit in place

One small value that people change where it stands, such as a name or a note. For values that belong together, or a change
with consequences, use a form with a button.

```html
<span id="name">
  <button type="button"><span data-value>Acme</span></button>
  <input hidden value="Acme" aria-label="Name" required data-error="Enter a name." />
  <span hidden role="alert"></span>
</span>
```

```ts
import { attachEditInPlace } from '@galanov-and-co/headless-components/edit-in-place';

const name = attachEditInPlace(document.querySelector('#name')!, {
  save: async (value) =>
    (await rename(value)) ? undefined : 'This name is taken. Try another one.',
});
```

- Enter or a click elsewhere saves, Escape goes back. Neither sends a form around it nor closes a dialog. Going to another
  window saves nothing.
- `save` gets the new value without extra spaces or line breaks, only when it changed and the browser's rules for the field
  allow it. It returns nothing when the value is saved, or a text that says what to do: the field then stays open with what
  people typed.
- It returns `false` when the value doesn't count yet, such as an email address that has to be confirmed first. The old
  value stays. Once that step is over, call `name.finish(value)`: the value is confirmed like any other change. When people
  keep the old one, call `name.finish()`. `name.set(value)` only shows a value that changed elsewhere.
- When people leave with a click on a link, `save` runs while the page goes away: send the value with
  `fetch(…, { keepalive: true })`.
- While `save` runs, the field stays open and can't be changed. The element around it has `aria-busy="true"`.
- `data-error` says what to do about a mistake that the browser finds. `data-empty` on `[data-value]` is what an empty value
  says, such as "Add a note".
- The button gets the focus back, unless people clicked elsewhere.
- To style: `[data-saved]` for two seconds after a change is saved, `[data-is-empty]` on an empty value, and `[data-rest]`
  on the element around it right after closing: `still` until the mouse moves, then `moved` until the next key. With it, hide
  the signs of hover and focus on a value that people have just finished.

## Message at a control

What came of an action, over the page and at the button that started it, when the word on the button doesn't say enough.

```html
<button type="button">Save</button>
<div popover role="alert" data-message-at-control>
  Not saved. <button type="button">Try again</button>
</div>
```

```ts
import { attachMessageAtControl } from '@galanov-and-co/headless-components/message-at-control';
import '@galanov-and-co/headless-components/message-at-control.css';

attachMessageAtControl(message);
// When there is something to say:
message.showPopover({ source: button });
```

- It goes with the next click anywhere and with Escape: no close button, no timer. A button in it still does its work, which may open it again.
- It opens under its button, or above where there is no room. When the button is out of sight, or in a browser without CSS
  anchor positioning, it stands at the bottom of the window.
- Set its distance from the window's edge with `--message-edge` and from the button with `--message-gap`. For the cascade
  layer of the styles, see the menu.

## Searchable select

One value from a list too long to read through. Up to about eight options, use the browser's own `select`: it needs no
script and is best on phones.

```html
<span id="label">Role</span>
<button type="button" popovertarget="roles" aria-labelledby="label value">
  <span id="value">Admin</span>
</button>
<div id="roles" popover role="dialog" aria-labelledby="label">
  <input type="search" aria-label="Search" autocomplete="off" />
  <p role="status" data-nothing="Nothing found"></p>
  <ul role="listbox" aria-labelledby="label">
    <li role="option" id="role-1" aria-current="true">Admin</li>
    <li role="option" id="role-2">Viewer</li>
  </ul>
</div>
```

```ts
import { attachSearchableSelect } from '@galanov-and-co/headless-components/searchable-select';

attachSearchableSelect(document.querySelector('[popovertarget="roles"]')!, (option) => {
  // Save it, then move `aria-current` to it and write its name on the button.
});
```

- The search finds any part of a name, in any order, without accents or capital letters. Enter takes the highlighted
  option: the chosen one at first, then the first match.
- `onpick` runs only when people take another option than the one with `aria-current="true"`. The list has closed by then,
  and the button has the focus.
- Every option needs an id. The page may add, remove or reorder options at any time, also while the list is open.
- Typing on the button opens the list and starts the search. On a phone the keyboard waits until people tap the search.
- Style the highlighted option with `[aria-selected='true']`, for the mouse too, and hide `[hidden]` ones. Position and
  size are yours: it has no styles.
- A form around it hears nothing of the search. Send the value with an `<input type="hidden">`.
- It is built on [`@github/combobox-nav`](https://github.com/github/combobox-nav).

## Search while typing

Decides when to ask a server while people type, and which answer still counts. The page decides what it shows, such as the
rows of a list below the field.

```ts
import { searchWhileTyping } from '@galanov-and-co/headless-components/search-while-typing';

const search = searchWhileTyping({
  find: async (text, signal) => ({ found: await findPeople(text, signal), all: false }),
  onfound: (found) => showRows(found ?? firstRows),
  onerror: () => showTryAgain(),
});
input.addEventListener('input', () => search.type(input.value));
input.addEventListener('keydown', ({ key, isComposing }) => {
  if (key === 'Enter' && !isComposing) search.enter(input.value);
});
```

- It asks 0.3 seconds after the last key, and at once with `enter`. A new request cancels the older one.
- `find` returns `{ found, all }`. Hand `signal` to `fetch`, so that a cancelled request ends.
- Let `find` throw when the request fails, also for an answer such as 500, which `fetch` itself doesn't count as a failure.
  `onerror` then hears of it, and the same text can be asked again.
- It asks from 3 letters on; `fewest` changes that. Below it, `onfound` gets `undefined`.
- An answer is remembered for a minute. If it says `all: true`, longer texts that start with the same letters only filter it in
  the page, with your `matches: (one, text) => boolean`. It has to find what the server would.
- Call `forget()` after people added or removed something the search finds. Otherwise the old answer shows for up to a minute.
- `stop()` cancels what is under way, for example when the field goes away.

## Suggestions

What people may mean while they type, such as a person by the beginning of their email. They choose one, or go on typing
something new. To choose from a fixed list, use the searchable select.

```html
<input aria-controls="people" aria-label="Email" autocomplete="off" />
<ul id="people" popover="manual" role="listbox" aria-label="People">
  <template>
    <li role="option"><span data-value></span> <span data-note></span></li>
  </template>
</ul>
```

```ts
import { attachSuggestions } from '@galanov-and-co/headless-components/suggestions';

attachSuggestions(document.querySelector('[aria-controls="people"]')!, {
  find: async (text, signal) => ({ found: await findPeople(text, signal), all: false }),
  onerror: (error) => report(error),
});
```

- It takes the options of search while typing, except `onfound`. Each suggestion is `{ value, note }`: the field gets the
  `value`, the `note` only helps to recognise it. At most five show.
- Nothing is highlighted by itself: Enter sends what people typed, until they choose with the arrow keys or the mouse.
  Escape closes the list and not a dialog around it.
- A chosen value fires `input` and `change` on the field, as when the browser fills it in.
- When a request fails, the list only closes: people can always type the whole text.
- Position and size are yours: place the list with `position-area`. Its anchor is the field; for a box around the field, set
  `position-anchor`. A browser without CSS anchor positioning shows no list.
- Style the highlighted suggestion with `[aria-selected='true']`.
- It is built on [`@github/combobox-nav`](https://github.com/github/combobox-nav).

## Develop

```bash
pnpm storybook      # every state of every component, as plain HTML
pnpm test           # the logic that needs no browser
pnpm test:e2e       # Chromium, Firefox and WebKit, left-to-right and right-to-left
pnpm quality:local  # everything
```

For another component: a folder in `src/` with its script, styles, stories and tests, and an entry in `exports`. Don't
set `sideEffects` in `package.json`: with it a build can drop the styles.
