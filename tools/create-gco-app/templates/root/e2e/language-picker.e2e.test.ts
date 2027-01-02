import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { OFFER_DISMISSED_COOKIE } from './helpers/offer-dismissed.js';
import {
  pageJson,
  serverRendered,
  shippedLanguages,
  websiteURL,
  WEBSITES,
} from './helpers/websites.js';

/**
 * The header's language picker and the suggestion line, walked on the first website `.gco.spec.json` declares. The
 * one suite that runs without the line dismissed: each case sets its own browser language. Every case runs in both
 * Playwright projects; a case written for one form factor sets its viewport.
 */
const website = WEBSITES[0];
const base = website?.base ?? '/';
/** A page of the website, on its own host when the stack serves several. */
const at = (pathUnderBase: string): string =>
  website === undefined ? `${base}${pathUnderBase}` : websiteURL(website, pathUnderBase);
/** The languages the journeys visit: English, German and a right-to-left one. */
const unshipped =
  website === undefined
    ? []
    : ['en', 'de', 'ar'].filter((tag) => !shippedLanguages(website).includes(tag));

// A repository without a website, or whose first website ships fewer languages, still loads this file.
test.skip(website === undefined, '.gco.spec.json declares no website');
test.skip(unshipped.length > 0, `${website?.name} does not ship ${unshipped.join(', ')}`);

const DESKTOP = { width: 1280, height: 800 };
const NARROW = { width: 375, height: 812 };
const SSR = website !== undefined && serverRendered(website);

test.use({ storageState: { cookies: [], origins: [] } });

const trigger = (page: Page) => page.locator('button[popovertarget="lang-picker"]');
const picker = (page: Page) => page.locator('[data-lang-picker]');
const search = (page: Page) => page.locator('[data-lang-search]');
const rows = (page: Page) => page.locator('[data-lang-list] a[hreflang]');
const visibleRows = (page: Page) => page.locator('[data-lang-list] > :not([hidden]) a[hreflang]');
/** The suggestion line: the module fills it in static mode, the server renders it in SSR mode. */
const OFFER = '[data-lang-offer], [data-lang-suggestion]';

/**
 * Waits until the module has run: it writes `aria-expanded` and starts any offer fetch in one task, so once the
 * attribute is there and one more page task has passed, a fetch it started has been seen.
 */
async function moduleRan(page: Page): Promise<void> {
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** Where the parts of the page are. */
const places = (page: Page) =>
  page
    .locator('header, main, main *')
    .evaluateAll((elements) =>
      elements.map((element) => JSON.stringify(element.getBoundingClientRect())),
    );

async function cookie(page: Page, name: string): Promise<string | undefined> {
  return (await page.context().cookies()).find((stored) => stored.name === name)?.value;
}

test.describe('switching the page language from the header @smoke', () => {
  test('a search for germ leads with Deutsch, whose row moves to the German page and stores it', async ({
    page,
  }) => {
    await page.goto(at('en/'));
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
    await trigger(page).click();
    await expect(picker(page)).toBeVisible();
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
    await search(page).fill('germ');
    const first = visibleRows(page).first();
    await expect(first).toHaveAttribute('hreflang', 'de');
    await expect(first.locator('[lang="de"]')).toHaveCount(1);
    await first.click();
    await expect(page).toHaveURL(at('de/'));
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    expect(await cookie(page, 'locale')).toBe('de');
  });
});

test.describe('the picker by keyboard alone @smoke', () => {
  test.use({ viewport: DESKTOP });

  test('one Escape closes it, focus returns to the trigger, and it reopens unfiltered', async ({
    page,
  }) => {
    await page.goto(at('en/'));
    const total = await rows(page).count();
    for (let tabs = 0; tabs < 20; tabs += 1) {
      await page.keyboard.press('Tab');
      if (await trigger(page).evaluate((element) => element === document.activeElement)) break;
    }
    await expect(trigger(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeVisible();
    // Focus order: trigger, search, rows.
    await page.keyboard.press('Tab');
    await expect(search(page)).toBeFocused();
    await page.keyboard.type('fr');
    await expect(visibleRows(page).first()).toHaveAttribute('hreflang', 'fr');
    expect(await visibleRows(page).count()).toBeLessThan(total);
    await page.keyboard.press('ArrowDown');
    await expect(visibleRows(page).first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(picker(page)).toBeHidden();
    await expect(trigger(page)).toBeFocused();
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeVisible();
    await expect(search(page)).toHaveValue('');
    await expect(visibleRows(page)).toHaveCount(total);
  });

  test('a search for arab, ArrowDown and Enter move to the Arabic page, right to left and translated', async ({
    page,
  }) => {
    const main = page.locator('main');
    const arabicScript = /\p{Script=Arabic}/u;
    await page.goto(at('en/'));
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(main).not.toHaveText(arabicScript);
    await trigger(page).focus();
    await page.keyboard.press('Enter');
    await expect(picker(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(search(page)).toBeFocused();
    await page.keyboard.type('arab');
    const first = visibleRows(page).first();
    await expect(first).toHaveAttribute('hreflang', 'ar');
    await page.keyboard.press('ArrowDown');
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(at('ar/'));
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(main).toHaveText(arabicScript);
  });
});

test.describe('the picker on a right-to-left page @smoke', () => {
  test('mirrors, marks العربية current, and keeps each own name in its own direction', async ({
    page,
  }) => {
    await page.goto(at('ar/'));
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const viewport = page.viewportSize()!;
    const button = (await trigger(page).boundingBox())!;
    // The inline end of a right-to-left header is its left.
    expect(button.x + button.width / 2).toBeLessThan(viewport.width / 2);
    await trigger(page).click();
    await expect(picker(page)).toBeVisible();
    expect(await picker(page).evaluate((element) => getComputedStyle(element).direction)).toBe(
      'rtl',
    );
    if (viewport.width >= 640) {
      const popover = (await picker(page).boundingBox())!;
      expect(popover.x + popover.width / 2).toBeLessThan(viewport.width / 2);
    }
    const current = page.locator('[data-lang-list] a[aria-current="true"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveAttribute('hreflang', 'ar');
    await expect(current.locator('[lang="ar"]')).toHaveText('العربية');
    // Each own name keeps its own direction inside the mirrored list.
    expect(
      await rows(page)
        .first()
        .evaluate((link) => getComputedStyle(link).direction),
    ).toBe('rtl');
    const english = rows(page)
      .and(page.locator('[hreflang="en"]'))
      .locator('[lang="en"][dir]')
      .first();
    await expect(english).toHaveAttribute('dir', 'ltr');
    expect(await english.evaluate((name) => getComputedStyle(name).direction)).toBe('ltr');
    // The tags the Arabic catalog names in English: each such name carries lang="en".
    const catalog = await pageJson<Record<string, string>>(page, `${base}_i18n/ar.json`);
    const fallbackTags = catalog['language.fallback'];
    expect(typeof fallbackTags, 'the language.fallback message').toBe('string');
    const fallback = (fallbackTags ?? '').split(/\s+/).filter((tag) => tag !== '');
    for (const tag of fallback) {
      const name = page.locator(`[data-lang-list] a[hreflang="${tag}"] > [lang]`).nth(1);
      await expect(name, `${tag}'s English name`).toHaveAttribute('lang', 'en');
    }
  });
});

test.describe('the suggestion line @smoke', () => {
  test.use({ locale: 'de-DE' });

  test('offers German once and moves nothing, and after its close no line shows and nothing is fetched', async ({
    page,
  }) => {
    const offerFetches: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/_i18n/offer/')) offerFetches.push(request.url());
    });
    await page.goto(at('en/'));
    const offer = page.locator(OFFER);
    await expect(offer).toBeVisible();
    await expect(offer).toHaveAttribute('lang', 'de');
    // The module writes the row's resolved, absolute href; the server, the path.
    const href = await offer.locator('[data-lang-offer-link]').getAttribute('href');
    expect(new URL(href ?? '', page.url()).pathname).toBe(`${base}de/`);
    // In static mode the module fetches the line's strings; in SSR mode the server sends the line in the page.
    const fetched = SSR ? 0 : 1;
    expect(offerFetches).toHaveLength(fetched);
    const withOffer = await places(page);
    await offer.locator('[data-lang-offer-close]').click();
    await expect(offer).toBeHidden();
    expect(await cookie(page, OFFER_DISMISSED_COOKIE.name)).toBe(OFFER_DISMISSED_COOKIE.value);
    await page.reload();
    await moduleRan(page);
    // Static mode ships the line hidden for the module; SSR mode renders none after a dismissal.
    await expect(page.locator('[data-lang-offer]')).toHaveCount(SSR ? 0 : 1);
    await expect(offer).toBeHidden();
    expect(offerFetches).toHaveLength(fetched);
    expect(await places(page), 'the offer moved the page').toEqual(withOffer);
  });

  test('its link moves to the German page and stores the choice', async ({ page }) => {
    await page.goto(at('en/'));
    const link = page.locator(OFFER).locator('[data-lang-offer-link]');
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(at('de/'));
    expect(await cookie(page, 'locale')).toBe('de');
  });
});

test.describe('the picker without JavaScript @smoke', () => {
  test.use({ javaScriptEnabled: false, viewport: DESKTOP });

  test('opens and its Deutsch row links the German page', async ({ page }) => {
    await page.goto(at('en/'));
    await trigger(page).click();
    await expect(picker(page)).toBeVisible();
    await page.locator('[data-lang-list] a[hreflang="de"]').click();
    await expect(page).toHaveURL(at('de/'));
  });
});

test.describe('the picker on a narrow screen @smoke', () => {
  test.use({ viewport: NARROW });

  test('opens as a scrolling bottom sheet with tall rows and the search in view', async ({
    page,
  }) => {
    await page.goto(at('en/'));
    await trigger(page).click();
    await expect(picker(page)).toBeVisible();
    await search(page).focus();
    const sheet = (await picker(page).boundingBox())!;
    expect(sheet.x).toBeCloseTo(0, 0);
    expect(sheet.width).toBeCloseTo(NARROW.width, 0);
    expect(sheet.y + sheet.height).toBeCloseTo(NARROW.height, 0);
    const inView = async (selector: string): Promise<boolean> =>
      page
        .locator(selector)
        .first()
        .evaluate((element) => {
          const box = element.getBoundingClientRect();
          const view = window.visualViewport!;
          return (
            box.top >= view.offsetTop &&
            box.bottom <= view.offsetTop + view.height &&
            box.left >= view.offsetLeft &&
            box.right <= view.offsetLeft + view.width
          );
        });
    expect(await inView('[data-lang-search]')).toBe(true);
    expect(await inView('[data-lang-list] a[hreflang]')).toBe(true);
    // Emulation has no on-screen keyboard, so the visual viewport is the layout one. A sheet of a fixed height keeps
    // the field where it was as the list filters, at the top, clear of where a keyboard rises.
    const fieldTop = async (): Promise<number> => (await search(page).boundingBox())!.y;
    const before = await fieldTop();
    await search(page).fill('germ');
    await expect(visibleRows(page)).not.toHaveCount(await rows(page).count());
    expect(await fieldTop()).toBeCloseTo(before, 0);
    await search(page).fill('');
    const heights = await rows(page).evaluateAll((links) =>
      links.map((link) => link.getBoundingClientRect().height),
    );
    expect(heights.filter((height) => height < 44)).toEqual([]);
    const list = page.locator('[data-lang-list]');
    const scrolled = await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
  });
});
