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

/**
 * Call `restart` from a task of its own, and return how to call it off.
 *
 * A restart asked for by the task that has just committed a render kills the
 * app on iOS. That task still holds the commit's mount step, to run when the
 * task ends; the reload tears the renderer down on the main thread meanwhile,
 * and the step then runs against freed memory (`SIGSEGV` in
 * `Scheduler::uiManagerDidFinishTransaction`, React Native 0.86). An effect of
 * the first render is such a task. A timer's task has committed nothing.
 */
function restartInOwnTask(restart: () => Promise<void>): () => void {
  const timer = setTimeout(() => void restart(), 0);
  return () => clearTimeout(timer);
}

const I18nContext = createContext<I18n | undefined>(undefined);

interface Active {
  readonly locale: Locale;
  readonly t: T;
}

/**
 * How the running layout stands to the language startup resolved: `agrees`;
 * `restart`, when it disagrees and the app has not yet restarted for this
 * direction; `stuck`, when it disagrees although the app already did.
 */
type Layout = 'agrees' | 'restart' | 'stuck';

function startup(): { readonly active: Active; readonly layout: Layout } {
  const locale = resolveLanguage(readStored().language, deviceTags(), MODE);
  const t = activate(locale);
  const layout = !syncDirection(locale)
    ? 'agrees'
    : readStored().restartedFor === directionOf(locale)
      ? 'stuck'
      : 'restart';
  return { active: { locale, t }, layout };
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
  const [started] = useState(startup);
  const [active, setActive] = useState(started.active);

  // Startup: the layout direction has to be the resolved language's. When the
  // running layout disagrees, restart once; a second disagreement is left alone.
  useEffect(() => {
    if (started.layout === 'agrees') {
      if (readStored().restartedFor !== undefined) writeStored({ restartedFor: undefined });
      return undefined;
    }
    if (started.layout === 'stuck') return undefined;
    writeStored({ restartedFor: directionOf(started.active.locale) });
    return restartInOwnTask(restart);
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
              restartInOwnTask(restart);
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
  // Nothing is drawn below while the startup restart is on its way: screens
  // laid out the wrong way would show for a moment, and render on into the reload.
  return (
    <I18nContext.Provider value={value}>
      {started.layout === 'restart' ? null : children}
    </I18nContext.Provider>
  );
}

/** The active language. Throws outside `I18nProvider`. */
export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (value === undefined)
    throw new Error('useI18n needs an I18nProvider above it (src/app/_layout.tsx).');
  return value;
}
