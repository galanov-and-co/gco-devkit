import { describe, expect, it } from 'vitest';

import { mobileOutputs } from '../src/sync/mobile.js';

/** `intl-data.ts` as sync writes it for a component shipping `shipped`. */
const loader = (shipped: readonly string[]): string => {
  const outputs = mobileOutputs('mobile/app', { shipped, indexed: [], product: shipped }, { types: '', native: false });
  const intl = outputs.find((o) => o.file === 'mobile/app/src/utils/i18n/intl-data.ts');
  if (intl === undefined) throw new Error('sync writes no intl-data.ts');
  return intl.content;
};

const body = (requires: readonly string[]): string => requires.map((id) => `      require('@formatjs/${id}.js');\n`).join('');

describe('the generated Intl data loader', () => {
  it('requires, per language, exactly the files the language formats with alone: a proxy’s plural rules with its sets', () => {
    const cases = [
      // kbd has no data of its own in any set: every one is Russian's, Russian's plural rules with them.
      [
        'kbd',
        [
          'intl-pluralrules/locale-data/ru',
          'intl-numberformat/locale-data/ru',
          'intl-datetimeformat/locale-data/ru',
          'intl-relativetimeformat/locale-data/ru',
          'intl-listformat/locale-data/ru',
        ],
      ],
      // bi formats every set as English.
      [
        'bi',
        [
          'intl-pluralrules/locale-data/en',
          'intl-numberformat/locale-data/en',
          'intl-datetimeformat/locale-data/en',
          'intl-relativetimeformat/locale-data/en',
          'intl-listformat/locale-data/en',
        ],
      ],
      [
        'de',
        [
          'intl-pluralrules/locale-data/de',
          'intl-numberformat/locale-data/de',
          'intl-datetimeformat/locale-data/de',
          'intl-relativetimeformat/locale-data/de',
          'intl-listformat/locale-data/de',
        ],
      ],
    ] as const;
    const content = loader(cases.map(([tag]) => tag));
    expect(content).toContain(
      `  switch (locale) {\n${cases.map(([tag, requires]) => `    case '${tag}':\n${body(requires)}      return;\n`).join('')}  }\n`,
    );
  });
});
