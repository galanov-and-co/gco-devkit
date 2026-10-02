import { getLanguage } from '@galanov-and-co/i18n/registry';
import { expect, test } from '@playwright/test';

import { COMPONENT_ROOT } from '../../src/i18n/component-root.ts';
import { fontStack } from '../../src/i18n/fonts.ts';
import { USER_FACING_LOCALES } from '../../src/i18n/locales.ts';

/**
 * One baseline per script-and-direction class, in place of one per language: the home page in one
 * language of each class the frontend ships, `script-<class>.png`. A class none of the frontend's
 * languages writes in has no baseline, and the first test prints which language stands for which
 * class. Latin is represented by Vietnamese where the frontend ships it: its stacked diacritics are
 * the tallest marks Latin text carries.
 *
 * VRT sees regressions only, so a first baseline with clipped marks would stand for good
 * (guardrails-audit item 8). Inspect each first baseline at full resolution, never as a thumbnail,
 * beside `clipping-fixture.png`: the planted fixture below sets Thai and Myanmar at
 * `line-height: 1` in an `overflow: hidden` box, which clips their marks, and the same text at
 * `line-height: 1.5`, which does not. The test proves both by measurement as well, since geometry
 * alone cannot: the clipped box reports `scrollHeight == clientHeight`.
 */

interface ScriptClass {
  readonly name: string;
  readonly scripts: readonly string[];
  /** The language to use when the frontend ships it; otherwise its first language in the class. */
  readonly prefer: string;
}

const CLASSES: readonly ScriptClass[] = [
  { name: 'latin', scripts: ['Latn'], prefer: 'vi' },
  { name: 'cyrillic', scripts: ['Cyrl'], prefer: 'ru' },
  { name: 'cjk', scripts: ['Jpan', 'Hans', 'Hant', 'Hani', 'Kore'], prefer: 'ja' },
  { name: 'arabic', scripts: ['Arab'], prefer: 'ar' },
  { name: 'hebrew', scripts: ['Hebr'], prefer: 'he' },
  { name: 'devanagari', scripts: ['Deva'], prefer: 'hi' },
  { name: 'thai', scripts: ['Thai'], prefer: 'th' },
  { name: 'ethiopic', scripts: ['Ethi'], prefer: 'am' },
];

const shipped: readonly string[] = USER_FACING_LOCALES;

/** Each class's representative language among the frontend's, or none. */
const REPRESENTATIVES = CLASSES.flatMap((scriptClass) => {
  const members = shipped.filter((tag) =>
    scriptClass.scripts.includes(getLanguage(tag)?.script ?? ''),
  );
  const tag = members.includes(scriptClass.prefer) ? scriptClass.prefer : members[0];
  return tag === undefined ? [] : [{ ...scriptClass, tag }];
});

test('picks one language per script class @vrt', () => {
  const absent = CLASSES.filter((c) => !REPRESENTATIVES.some((r) => r.name === c.name)).map(
    (c) => c.name,
  );
  console.log(
    `script-classes: ${REPRESENTATIVES.map((r) => `${r.name}=${r.tag}`).join(', ')}; ` +
      `not shipped: ${absent.length === 0 ? 'none' : absent.join(', ')}`,
  );
  expect(REPRESENTATIVES.length, 'no script class among the frontend languages').toBeGreaterThan(0);
});

for (const { name, tag } of REPRESENTATIVES) {
  test(`home page in the ${name} class (${tag}) renders consistently @vrt`, async ({ page }) => {
    await page.goto(`${COMPONENT_ROOT}${tag}/`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('html')).toHaveAttribute('lang', tag);
    await expect(page.locator('html')).toHaveAttribute('dir', getLanguage(tag)?.direction ?? 'ltr');
    await expect(page).toHaveScreenshot(`script-${name}.png`, {
      fullPage: true,
      animations: 'disabled',
    });
  });
}

/** The planted fixture's text: tone marks above and tails below the line (Thai), stacked medials (Myanmar). */
const FIXTURE = [
  { lang: 'th', text: 'ญี่ปุ่นฎีกาปฏิบัติ' },
  { lang: 'my', text: 'ကြိုးစားပြီး ညှိနှိုင်း' },
] as const;

test('planted clipping fixture: line-height 1 clips Thai and Myanmar, 1.5 does not @vrt', async ({
  page,
}) => {
  await page.goto(`${COMPONENT_ROOT}${shipped.includes('en') ? 'en' : (shipped[0] ?? '')}/`);
  await page.waitForLoadState('networkidle');
  const cases = FIXTURE.flatMap(({ lang, text }) =>
    [1, 1.5].map((lineHeight) => ({
      lang,
      text,
      lineHeight,
      font: fontStack(lang) ?? 'system-ui',
    })),
  );

  const measured = await page.evaluate((input) => {
    const fixture = document.createElement('div');
    fixture.id = 'clipping-fixture';
    fixture.style.cssText =
      'display:grid;gap:16px;padding:16px;width:max-content;background:#fff;color:#000;font-size:48px';
    document.body.replaceChildren(fixture);
    const canvas = document.createElement('canvas').getContext('2d');
    if (canvas === null) throw new Error('no 2d canvas');
    return input.map(({ lang, text, lineHeight, font }) => {
      const box = document.createElement('div');
      box.lang = lang;
      box.style.cssText = `line-height:${lineHeight};overflow:hidden;white-space:nowrap;font-family:${font}, system-ui, sans-serif`;
      // A zero-size inline box sits on the baseline, so its top is the baseline's y.
      const baseline = document.createElement('span');
      baseline.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      box.append(text, baseline);
      fixture.append(box);
      const rect = box.getBoundingClientRect();
      const y = baseline.getBoundingClientRect().top;
      const style = getComputedStyle(box);
      canvas.font = `${style.fontSize} ${style.fontFamily}`;
      const ink = canvas.measureText(text);
      return {
        lang,
        lineHeight,
        cutTop: Math.max(0, rect.top - (y - ink.actualBoundingBoxAscent)),
        cutBottom: Math.max(0, y + ink.actualBoundingBoxDescent - rect.bottom),
        geometryOverflows: box.scrollHeight > box.clientHeight,
      };
    });
  }, cases);
  console.log(`clipping-fixture: ${JSON.stringify(measured)}`);

  await expect(page.locator('#clipping-fixture')).toHaveScreenshot('clipping-fixture.png', {
    animations: 'disabled',
  });
  const clipped = (m: (typeof measured)[number]): boolean => m.cutTop + m.cutBottom > 1;
  expect(
    measured.filter((m) => m.lineHeight === 1 && !clipped(m)),
    'line-height 1 must clip',
  ).toEqual([]);
  expect(
    measured.filter((m) => m.lineHeight === 1.5 && clipped(m)),
    'line-height 1.5 must not clip',
  ).toEqual([]);
});
