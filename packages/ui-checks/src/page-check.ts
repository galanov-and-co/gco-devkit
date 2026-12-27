import { expect, test } from '@playwright/test';

import { findUnchecked } from './completeness.ts';
import { findProblems } from './find-problems.ts';
import { readScreens } from './screens.ts';
import { BRANCH_PORT } from './servers.ts';
import { branchSide, hasOneTheme, type Checks } from './settings.ts';
import { VIEWS, visits, wantsEveryLanguage } from './views.ts';

/** Defines one test per screen, view and language, which lists everything wrong with the page. */
export function pageCheck(checks: Checks): void {
  const side = branchSide(checks);
  test('every page or component is checked', () => {
    expect(findUnchecked(side)).toEqual([]);
  });

  for (const screen of readScreens(side))
    for (const { view, language, address } of visits(screen, checks, wantsEveryLanguage()))
      test(`${screen.id}: ${view} ${language}`, async ({ browser }) => {
        const { width, height, target, touch, dark } = VIEWS[view];
        const context = await browser.newContext({
          viewport: { width, height },
          hasTouch: touch,
          colorScheme: dark ? 'dark' : 'light',
          // The browser speaks the page's language, or every page also shows the offer to read it in another.
          locale: language,
        });
        const opening = {
          url: `http://127.0.0.1:${BRANCH_PORT}${address}`,
          status: screen.status,
          story: checks.screens === 'stories',
          oneTheme: hasOneTheme(checks),
        };
        const problems = await findProblems(await context.newPage(), opening, {
          target,
          systemFonts: checks.systemFonts,
        });
        await context.close();
        expect(problems).toEqual([]);
      });
}
