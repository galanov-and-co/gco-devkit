import { useEffect } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

import { deviceLocaleTags, i18n } from './instance';
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from './locales';
import { resolveLocale } from './resolve-locale';

/**
 * Keep the active language in step with the device's, across foregrounding.
 *
 * On iOS the system language is fixed for the process lifetime — changing it
 * relaunches the app. **On Android it is not**: the user can change the app's or
 * the system's language and return to a still-running process, so a locale read
 * once at startup goes stale and the app keeps rendering the old language until
 * it is killed. That bug reproduces only on Android, only after backgrounding,
 * and never in a simulator run that starts fresh — it is far cheaper to handle
 * here than to find later.
 *
 * The hook is deliberately platform-NEUTRAL: on iOS the re-read simply always
 * agrees with the current language, so there is nothing to branch on.
 */
export function useDeviceLocale(): void {
  useEffect(() => {
    const syncFromDevice = (): void => {
      const next = resolveLocale(deviceLocaleTags(), SUPPORTED_LOCALES, DEFAULT_LOCALE);
      // `changeLanguage` re-renders every `useTranslation` consumer. Guarding on
      // equality keeps a plain foreground from re-rendering the whole tree.
      if (next !== i18n.language) void i18n.changeLanguage(next);
    };

    const subscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'active') syncFromDevice();
    });
    return () => subscription.remove();
  }, []);
}
