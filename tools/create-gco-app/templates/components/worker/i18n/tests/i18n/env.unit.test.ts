import { formatDate, I18nError, toLocaleTag } from '@galanov-and-co/i18n';
import { makeTestEnv } from '@tests/helpers/test-env';
import { env as bindings } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { validateEnv } from '@/env';
import { catalogFor } from '@/i18n/catalog';
import { catalogOptions } from '@/i18n/request';

describe('the i18n env vars', () => {
  it('reads I18N_MODE', () => {
    expect(validateEnv(makeTestEnv({ I18N_MODE: 'staging' })).I18N_MODE).toBe('staging');
  });

  it('refuses an I18N_MODE outside production, staging and development', () => {
    expect(() => validateEnv({ ...makeTestEnv(), I18N_MODE: 'prod' })).toThrow(/I18N_MODE/);
  });
});

describe('the date refusal a test runs with', () => {
  // `catalogFor` refuses date options outside the kept sets, in every language, only where asked, and by default
  // outside `production`: a test, in `production` mode, asks through the env `makeTestEnv` makes.
  it('refuses in a test env made by makeTestEnv, in production mode', () => {
    const env = makeTestEnv();
    expect(validateEnv(env).I18N_REFUSE_UNKEPT_DATES).toBe(true);
    expect(catalogOptions(env)).toEqual({ mode: 'production', refuseUnkeptDates: true });
  });

  it('throws for a date shape outside the kept sets once catalogFor reads with those options', async () => {
    const env = makeTestEnv();
    await catalogFor(bindings, toLocaleTag('en'), catalogOptions(env));
    expect(() =>
      formatDate(new Date(0), toLocaleTag('en'), { year: 'numeric', minute: '2-digit' }),
    ).toThrow(I18nError);
  });

  it('leaves it to the mode in a deployed env, which sets only I18N_MODE', () => {
    expect(catalogOptions({ I18N_MODE: 'production' })).toEqual({
      mode: 'production',
      refuseUnkeptDates: undefined,
    });
    expect(() => validateEnv({ ...makeTestEnv(), I18N_REFUSE_UNKEPT_DATES: 'true' })).toThrow(
      /I18N_REFUSE_UNKEPT_DATES/,
    );
  });
});
