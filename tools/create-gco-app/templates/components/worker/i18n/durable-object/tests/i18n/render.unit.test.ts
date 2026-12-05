import { toLocaleTag } from '@galanov-and-co/i18n';
import { makeTestEnv } from '@tests/helpers/test-env';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { catalogFor } from '@/i18n/catalog';
import { DEFAULT_LOCALE, USER_FACING_LOCALES } from '@/i18n/locales';
import { renderLocale, translatorFor } from '@/i18n/render';

/** The host's env in a test: `makeTestEnv`'s vars, and the `ASSETS` the plugin serves the synced catalogs from. */
const renderEnv = () => ({ ...makeTestEnv(), ASSETS: env.ASSETS });

/** `locale`'s `t`, read straight from `catalogFor` as a test env asks. */
const direct = (locale: string) =>
  catalogFor(env, toLocaleTag(locale), { mode: 'production', refuseUnkeptDates: true });

describe('translatorFor', () => {
  /** A message with no params, from the error keys every product catalog carries (`i18n/en.json`). */
  const key = 'error.internal';

  it.each([...USER_FACING_LOCALES])(
    'renders a catalog message in %s, the language it is given',
    async (locale) => {
      const t = await translatorFor(renderEnv(), locale);
      expect(t(key)).toBe((await direct(locale))(key));
    },
  );

  it.each(['en-XA', 'ar-XB', 'xx'])(
    'renders %s, which the host does not ship to people, in the default language',
    async (locale) => {
      expect(renderLocale(locale)).toBe(DEFAULT_LOCALE);
      const t = await translatorFor(renderEnv(), locale);
      expect(t(key)).toBe((await direct(DEFAULT_LOCALE))(key));
    },
  );
});
