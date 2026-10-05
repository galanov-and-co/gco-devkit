/**
 * portfolio/rules/i18n.md §4, "never rely on the runtime's ambient locale", for a language the engine does not
 * claim (decisions.md PD-139): Node has no `ny` locale, and its own `Intl` formats and sorts `ny` with the host's
 * default locale. The package must print one string and one order whatever that default is. Each case is a
 * process of its own (`host-default-child.ts`), since ICU reads `LC_ALL` once at startup.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

interface Printed {
  defaultLocale: string;
  /** Node's own `Intl.NumberFormat('ny')`: the control, which does follow the host. */
  native: string;
  number: string;
  sorted: string[];
  collator: string;
}

const CHILD = fileURLToPath(new URL('./host-default-child.ts', import.meta.url));

function under(lcAll: string): Printed {
  const out = execFileSync(process.execPath, [CHILD], { env: { ...process.env, LC_ALL: lcAll, LANG: lcAll }, encoding: 'utf8' });
  return JSON.parse(out) as Printed;
}

describe('ny, which Node does not claim, under three default locales', () => {
  const english = under('en_US.UTF-8');
  const german = under('de_DE.UTF-8');
  const czech = under('cs_CZ.UTF-8');

  it('did run under each default, and Node’s own Intl follows it (the control)', () => {
    expect([english.defaultLocale, german.defaultLocale, czech.defaultLocale]).toEqual(['en-US', 'de-DE', 'cs-CZ']);
    expect(english.native).toBe('1,234,567.891');
    expect(german.native).toBe('1.234.567,891');
    expect(czech.native).not.toBe(english.native);
  });

  it('formats its number as one string: CLDR’s for ny, through the packaged data', () => {
    expect(english.number).toBe('1,234,567.891');
    expect(german.number).toBe(english.number);
    expect(czech.number).toBe(english.number);
  });

  it('sorts in root order, with the caller’s options: no Czech "ch" after "h", numeric kept', () => {
    expect(english.sorted).toEqual(['chakudya', 'cz', 'dzina', 'hatchi', 'item 9', 'item 10', 'iwe']);
    expect(german.sorted).toEqual(english.sorted);
    expect(czech.sorted).toEqual(english.sorted);
    expect([english.collator, german.collator, czech.collator]).toEqual(['en', 'en', 'en']);
  });
});
