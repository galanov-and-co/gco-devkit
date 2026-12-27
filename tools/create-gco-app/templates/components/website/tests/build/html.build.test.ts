import { HtmlValidate } from 'html-validate';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LOCALE } from '../../src/i18n/locales.ts';
import { builtPages, DIST } from './built-pages.ts';

const validator = new HtmlValidate({
  root: true,
  extends: ['html-validate:a11y'],
  // Astro writes a component's `<style>` where the component is.
  elements: ['html5', { style: { inherit: 'style', flow: true } }],
  rules: {
    'attribute-allowed-values': 'error',
    'close-order': 'error',
    'element-permitted-content': 'error',
    'element-required-attributes': 'error',
    'heading-level': ['error', { minInitialRank: 'any', sectioningRoots: [] }],
    'no-dup-id': 'error',
    'no-implicit-close': 'error',
    'no-missing-references': 'error',
    'text-content': 'error',
    // A `<search>` needs no submit button, and Baseline has no native element for a region.
    'wcag/h30': 'off',
    'prefer-native-element': ['error', { exclude: ['region'] }],
  },
});

// Every language has the same markup, so one is enough.
const pages = builtPages().filter((page) => page.startsWith(`${DEFAULT_LOCALE}${path.sep}`));

describe('the HTML of the built pages', () => {
  it('is checked on a page', () => {
    expect(pages).not.toEqual([]);
  });

  it.each(pages)('is valid on %s', async (page) => {
    const { results } = await validator.validateString(
      readFileSync(path.join(DIST!, page), 'utf8'),
    );
    const problems = results.flatMap(({ messages }) =>
      messages.map(
        ({ ruleId, message, line }) =>
          `${message} (${ruleId}), ${page}, line ${line} of the built page`,
      ),
    );
    expect(problems, problems.join('\n')).toEqual([]);
  });
});
