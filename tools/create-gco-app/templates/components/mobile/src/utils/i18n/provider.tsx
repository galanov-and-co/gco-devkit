/**
 * The app's language: resolved at startup, changed by the picker or a link,
 * kept on the device, and applied to the catalog, the `Intl` data and the
 * layout direction together.
 */
import { assertIntlCapabilities, createT, formattersFor, toLocaleTag } from '@galanov-and-co/i18n';
import type { T } from '@galanov-and-co/i18n';
import type { Direction } from '@galanov-and-co/i18n/registry';
import { reloadAppAsync } from 'expo';
import { getLocales } from 'expo-localization';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Alert, AppState } from 'react-native';

import { catalogOf } from './catalog';
import { directionOf, syncDirection } from './direction';
import { loadIntlData } from './intl-data';
import type { Locale } from './locales';
import { MODE } from './mode';
import { linkedLanguage, resolveLanguage } from './resolve';
import { readStored, writeStored } from './storage';

export interface I18n {
  /** The language the app renders in. */
  readonly locale: Locale;
  /** Its direction, from the registry. */
  readonly direction: Direction;
  /** Messages of `locale`'s catalog. */
  readonly t: T;
  /**
   * Switch to the language `tag` resolves to, and keep it. Returns false, and
   * changes nothing, when `tag` must be ignored: a pseudo-locale in production.
   */
  readonly setLanguage: (tag: string) => boolean;
}

/** The device's language tags, most preferred first. */
export function deviceTags(): string[] {
  return getLocales().map((locale) => locale.languageTag);
}

/**
 * Make `locale` the active language: register its `Intl` data (that language's
 * only), check the runtime formats it, and compile `t` over its catalog.
 */
export function activate(locale: Locale): T {
  loadIntlData(locale);
  const tag = toLocaleTag(locale);
  assertIntlCapabilities([tag]);
  return createT(catalogOf(locale), { locale: tag, formatters: formattersFor(tag) });
}

const restartApp = (): Promise<void> => reloadAppAsync('layout direction');

const I18nContext = createContext<I18n | undefined>(undefined);

interface Active {
  readonly locale: Locale;
  readonly t: T;
}

function startup(): Active {
  const locale = resolveLanguage(readStored().language, deviceTags(), MODE);
  return { locale, t: activate(locale) };
}

/**
 * Hold the active language for everything below. `restart` reloads the app;
 * tests pass their own.
 */
export function I18nProvider({
  children,
  restart = restartApp,
}: {
  readonly children: ReactNode;
  readonly restart?: () => Promise<void>;
}) {
  const [active, setActive] = useState<Active>(startup);

  // Startup: the layout direction has to be the resolved language's. When the
  // running layout disagrees, restart once; a second disagreement is left alone.
  useEffect(() => {
    const direction = directionOf(active.locale);
    const { restartedFor } = readStored();
    if (!syncDirection(active.locale)) {
      if (restartedFor !== undefined) writeStored({ restartedFor: undefined });
    } else if (restartedFor !== direction) {
      writeStored({ restartedFor: direction });
      void restart();
    }
    // Startup only: a change made later prompts instead (see `apply`).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once at startup by design
  }, []);

  const apply = useCallback(
    (locale: Locale): void => {
      const t = activate(locale);
      setActive({ locale, t });
      if (!syncDirection(locale)) return;
      Alert.alert(
        t('app.language.restartTitle'),
        t('app.language.restartBody'),
        [
          {
            text: t('app.language.restart'),
            onPress: () => {
              writeStored({ restartedFor: directionOf(locale) });
              void restart();
            },
          },
        ],
        { cancelable: false },
      );
    },
    [restart],
  );

  const setLanguage = useCallback(
    (tag: string): boolean => {
      const locale = linkedLanguage(tag, MODE);
      if (locale === undefined) return false;
      // Kept only once it applies: a language that fails to load must not be
      // the one every later start resolves to.
      if (locale !== active.locale) apply(locale);
      writeStored({ language: locale });
      return true;
    },
    [active.locale, apply],
  );

  // A person who never chose follows the device. On Android the device
  // language can change while the app is in the background.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || readStored().language !== undefined) return;
      const locale = resolveLanguage(undefined, deviceTags(), MODE);
      if (locale !== active.locale) apply(locale);
    });
    return () => subscription.remove();
  }, [active.locale, apply]);

  const value = useMemo<I18n>(
    () => ({ ...active, direction: directionOf(active.locale), setLanguage }),
    [active, setLanguage],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The active language. Throws outside `I18nProvider`. */
export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (value === undefined)
    throw new Error('useI18n needs an I18nProvider above it (src/app/_layout.tsx).');
  return value;
}
