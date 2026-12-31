import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { expect, test } from '../../tests/story-test.ts';

const button = (page: Page) => page.locator('button[popovertarget=cities]');
const popup = (page: Page) => page.locator('#cities');
const search = (page: Page) => page.getByRole('combobox', { name: 'Search' });
const option = (page: Page, name: string) => page.getByRole('option', { name, exact: true });
const highlighted = (page: Page) => page.locator('[role=option][aria-selected=true]');

test.beforeEach(async ({ page, openStory }) => {
  await openStory('searchable-select--cities');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
});

test('opens at the chosen value, with the focus in the search', async ({ page }) => {
  for (const open of [
    () => button(page).click(),
    () => button(page).press('Enter'),
    () => button(page).press('ArrowDown'),
  ]) {
    await open();
    await expect(search(page)).toBeFocused();
    await expect(highlighted(page)).toHaveText('Seoul');
    await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
    await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(popup(page)).toBeHidden();
    await expect(button(page)).toBeFocused();
    await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  }
});

test('has no accessibility mistakes, open, searched and without a match', async ({ page }) => {
  await button(page).click();
  for (const text of ['', 'pa', 'xyz']) {
    await search(page).fill(text);
    expect((await new AxeBuilder({ page }).include('[data-example]').analyze()).violations).toEqual(
      [],
    );
  }
});

test('typing finds without accents and in any order, and Enter takes the first match', async ({
  page,
}) => {
  await button(page).click();
  await search(page).fill('paulo sao');
  await expect(page.getByRole('option')).toHaveText(['São Paulo']);
  await search(page).fill('da nang');
  await expect(page.getByRole('option')).toHaveText(['Đà Nẵng']);
  await search(page).fill('BO');
  await expect(highlighted(page)).toHaveText('Bogotá');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeHidden();
  await expect(button(page)).toHaveText('Bogotá');
  await expect(button(page)).toBeFocused();
});

test.describe('in Turkish', () => {
  test.use({ locale: 'tr-TR' });

  test('finds names with an I, with and without its dot', async ({ page }) => {
    await button(page).click();
    for (const text of ['istanbul', 'İstanbul', 'ISTANBUL', 'ıstanbul']) {
      await search(page).fill(text);
      await expect(page.getByRole('option')).toHaveText(['İstanbul']);
    }
  });
});

test('keys that move the text cursor leave the highlight', async ({ page }) => {
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('bo');
  for (const key of ['Home', 'End', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp']) {
    await page.keyboard.press(key);
    await expect(highlighted(page)).toHaveText('Bogotá');
  }
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Bogotá');
});

test('leaves the keys of an unfinished word to the input method', async ({ page }) => {
  await button(page).click();
  await search(page).evaluate((input: HTMLInputElement) => {
    const send = (event: Event) => input.dispatchEvent(event);
    const press = (key: string, init: KeyboardEventInit) =>
      send(new KeyboardEvent('keydown', { key, bubbles: true, ...init }));
    send(new CompositionEvent('compositionstart', { bubbles: true }));
    input.value = 'bo';
    send(new InputEvent('input', { bubbles: true, isComposing: true }));
    for (const key of ['Escape', 'Tab', 'Enter']) press(key, { isComposing: true });
    send(new CompositionEvent('compositionend', { bubbles: true, data: 'bo' }));
    press('Enter', { keyCode: 229 }); // Safari
  });
  await expect(popup(page)).toBeVisible();
  await expect(highlighted(page)).toHaveText('Bogotá');
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Bogotá');
});

test('the keyboard works after a click beside the options', async ({ page }) => {
  const clickBeside = async () => {
    await button(page).click();
    await expect(search(page)).toBeFocused();
    await popup(page).evaluate((element) => {
      element.focus();
    });
  };
  await clickBeside();
  await page.keyboard.press('ArrowDown');
  await expect(highlighted(page)).toHaveText('Sydney');
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await clickBeside();
  await page.keyboard.type('osl');
  await expect(search(page)).toHaveValue('osl');
  await popup(page).evaluate((element) => {
    element.focus();
  });
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Oslo');
});

test('typing on the button starts the search', async ({ page }) => {
  await button(page).focus();
  await page.keyboard.type('zu');
  await expect(search(page)).toHaveValue('zu');
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Zürich');
});

test('says when nothing matches, and starts afresh the next time', async ({ page }) => {
  await button(page).click();
  await search(page).fill('xyz');
  await expect(page.getByRole('status')).toHaveText('Nothing found');
  await page.keyboard.press('Enter');
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await button(page).click();
  await expect(search(page)).toHaveValue('');
  await expect(page.getByRole('option')).toHaveCount(22);
  await expect(page.getByRole('status')).toHaveText('');
});

test('the mouse and the keyboard share one highlight', async ({ page }) => {
  // The list opens under the resting mouse and scrolls to the chosen value, as in a phone-sized window.
  await page.addStyleTag({
    content: `#cities { position-area: none; inset: 0 0 auto; inline-size: auto; max-block-size: 8rem;
      flex-direction: column-reverse; }`,
  });
  await button(page).click();
  // WebKit reports the resting mouse a moment later.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  await expect(highlighted(page)).toHaveText('Seoul');
  await option(page, 'Sydney').hover();
  await expect(highlighted(page)).toHaveText(['Sydney']);
  await page.keyboard.press('ArrowDown');
  await expect(highlighted(page)).toHaveText(['Tokyo']);
  await option(page, 'Paris').click();
  await expect(button(page)).toHaveText('Paris');
  await expect(popup(page)).toBeHidden();
});

test('calls the page only for another value', async ({ page }) => {
  await button(page).click();
  // The page writes the value again with every call, and with it takes this away.
  await page.locator('#value').evaluate((value) => value.append('!'));
  await option(page, 'Seoul').click();
  await expect(popup(page)).toBeHidden();
  await expect(button(page)).toHaveText('Seoul!');
});

test('a finger opens the list without the keyboard of the phone', async ({ page }) => {
  await button(page).dispatchEvent('pointerdown', { pointerType: 'touch' });
  await button(page).evaluate((element: HTMLElement) => {
    element.click();
  });
  await expect(popup(page)).toBeFocused();
  await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
});

test('Tab closes the list and goes on after the button', async ({ page }) => {
  await page
    .locator('[data-example]')
    .evaluate((story) => story.insertAdjacentHTML('afterend', '<input aria-label="Next">'));
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popup(page)).toBeHidden();
  await expect(page.getByLabel('Next')).toBeFocused();
});

test('disturbs neither a form nor a dialog around it', async ({ page }) => {
  await page.locator('[data-example]').evaluate((story) => {
    const [dialog, form] = [document.createElement('dialog'), document.createElement('form')];
    story.replaceWith(dialog);
    dialog.append(form);
    form.append(story);
    dialog.showModal();
    document.title = 'quiet';
    for (const type of ['input', 'change', 'submit']) {
      form.addEventListener(type, () => (document.title = type));
    }
  });
  await button(page).click();
  await search(page).fill('xyz');
  await page.keyboard.press('Enter');
  await search(page).fill('oslo');
  await page.keyboard.press('Enter');
  await expect(button(page)).toHaveText('Oslo');
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(popup(page)).toBeHidden();
  await expect(page.locator('dialog')).toHaveJSProperty('open', true);
  await expect(page).toHaveTitle('quiet');
});

test('takes options that come only when it opens, and many', async ({ page, openStory }) => {
  await openStory('searchable-select--five-hundred');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  await popup(page).evaluate((element) => {
    const list = element.querySelector('ul')!;
    const options = [...list.children];
    list.replaceChildren();
    element.addEventListener('beforetoggle', () => {
      queueMicrotask(() => {
        list.replaceChildren(...options);
      });
    });
  });
  await button(page).click();
  await expect(highlighted(page)).toHaveText('Role 480');
  await expect(highlighted(page)).toBeInViewport({ ratio: 1 });
  await search(page).fill('role 499');
  await expect(highlighted(page)).toHaveText('Role 499');
});

test('options that come while it is open are searched too, and the highlight stays', async ({
  page,
}) => {
  await button(page).click();
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('lo');
  await expect(highlighted(page)).toHaveText('London');
  await page.keyboard.press('ArrowDown');
  await expect(highlighted(page)).toHaveText('Oslo');
  await popup(page)
    .getByRole('listbox')
    .evaluate((list) => {
      for (const name of ['Rome', 'Barcelona']) {
        list.insertAdjacentHTML('afterbegin', `<li role="option">${name}</li>`);
      }
      // As a page does that counts them.
      for (const [at, option] of [...list.children].entries()) option.id = `city-${at}`;
    });
  await expect(page.getByRole('option')).toHaveText(['Barcelona', 'London', 'Oslo', 'São Paulo']);
  await expect(highlighted(page)).toHaveText(['Oslo']);
  const id = (await highlighted(page).getAttribute('id')) ?? '';
  await expect(search(page)).toHaveAttribute('aria-activedescendant', id);
});

test('works when people opened it before the script was there', async ({ page, openStory }) => {
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      const list = document.getElementById('cities');
      if (!list) return;
      observer.disconnect();
      list.showPopover();
    }).observe(document, { childList: true, subtree: true });
  });
  await openStory('searchable-select--cities');
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(highlighted(page)).toHaveText('Seoul');
  await option(page, 'Tokyo').click();
  await expect(button(page)).toHaveText('Tokyo');
});
