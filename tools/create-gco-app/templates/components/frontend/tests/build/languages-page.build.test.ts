import { getLanguage } from '@galanov-and-co/i18n/registry';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { builtPage } from './built-pages.ts';
import { USER_FACING_LOCALES } from '../../src/i18n/locales.ts';

describe('the /languages/ page', () => {
  const entries = [
    ...builtPage(path.join('en', 'languages', 'index.html')).querySelectorAll<HTMLAnchorElement>(
      'a[data-locale]',
    ),
  ];

  it('lists every user-facing language and no pseudo-locale', () => {
    expect(entries.map((entry) => entry.dataset['locale'])).toEqual([...USER_FACING_LOCALES]);
  });

  it("gives each entry its own language's lang and dir, and its name in itself", () => {
    const wrong = entries.filter((entry) => {
      const tag = entry.dataset['locale'] ?? '';
      const language = getLanguage(tag);
      return (
        entry.getAttribute('lang') !== tag ||
        entry.getAttribute('dir') !== language?.direction ||
        entry.textContent?.trim() !== language?.nativeName
      );
    });
    expect(wrong.map((entry) => entry.outerHTML)).toEqual([]);
  });

  it("starts every name at the page's start edge, whatever the name's own direction", () => {
    // An entry lays its name out from its own start; one written against the page is pushed to its own end,
    // which takes all three of these classes.
    const pushing = ['flex', 'justify-end', 'text-end'];
    const pages = [
      'en',
      ...USER_FACING_LOCALES.filter((tag) => getLanguage(tag)?.direction === 'rtl').slice(0, 1),
    ];
    for (const page of pages) {
      const document = builtPage(path.join(page, 'languages', 'index.html'));
      const laidOut = [...document.querySelectorAll<HTMLAnchorElement>('a[data-locale]')].map(
        (entry) => [
          entry.dataset['locale'],
          pushing.filter((name) => entry.classList.contains(name)),
        ],
      );
      const expected = USER_FACING_LOCALES.map((tag) => [
        tag,
        getLanguage(tag)?.direction === document.documentElement.dir ? ['flex'] : pushing,
      ]);
      expect(laidOut, `the ${page} page`).toEqual(expected);
    }
  });

  it('links each entry to the same page in its language', () => {
    const wrong = entries.filter(
      (entry) =>
        !new URL(entry.href, 'https://x.test/').pathname.endsWith(
          `/${entry.dataset['locale'] ?? ''}/languages/`,
        ),
    );
    expect(wrong.map((entry) => entry.outerHTML)).toEqual([]);
  });
});
