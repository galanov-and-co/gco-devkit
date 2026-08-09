/**
 * Unit test for `src/utils/i18n/use-device-locale.ts` — the Android foreground
 * re-read (`portfolio/rules/mobile/tech-stack.md` §1).
 *
 * On Android the user changes language and returns to a STILL-RUNNING process,
 * so a locale read once at startup goes stale and the app keeps rendering the
 * old language until it is killed. The bug reproduces only on Android, only
 * after backgrounding, and never in a run that starts fresh.
 *
 * The device locale is mocked because a test host has no device language to
 * change; the emulator half of this proof is the manual Android journey in the
 * phase's validation, which this test does not replace.
 *
 * A single-MARKET scaffold ships one language — mobile drops the pseudo-locale,
 * so its user-facing view of `['en', 'en-XA']` is `['en']` — so "it switched to
 * German" is not assertable here. `cimode` — i18next's own always-available
 * language — stands in as the "current language is not what the device wants"
 * state, which is the condition the hook exists to correct.
 */
import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { DEFAULT_LOCALE, i18n, useDeviceLocale } from '@/utils/i18n';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageTag: 'en-US' }]),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getLocales } = require('expo-localization') as {
  getLocales: jest.Mock<{ languageTag: string }[], []>;
};

/** Drive an AppState transition through whatever handler the hook registered. */
function emitAppState(handlers: ((state: AppStateStatus) => void)[], state: AppStateStatus) {
  for (const handler of handlers) handler(state);
}

describe('useDeviceLocale', () => {
  let handlers: ((state: AppStateStatus) => void)[];
  let removes: number;

  beforeEach(() => {
    handlers = [];
    removes = 0;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((type, handler) => {
      if (type === 'change') handlers.push(handler);
      return {
        remove: () => {
          removes += 1;
        },
      };
    });
    getLocales.mockReturnValue([{ languageTag: 'en-US' }]);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await i18n.changeLanguage(DEFAULT_LOCALE);
  });

  it('re-reads the device locale when the app comes to the foreground', async () => {
    await i18n.changeLanguage('cimode');
    renderHook(() => useDeviceLocale());

    await act(async () => {
      emitAppState(handlers, 'active');
      await Promise.resolve();
    });

    // `en-US` is not a declared locale; the region fallback lands on `en`.
    expect(i18n.language).toBe(DEFAULT_LOCALE);
  });

  it('falls back to the default locale when the device asks for one we do not ship', async () => {
    getLocales.mockReturnValue([{ languageTag: 'ja-JP' }]);
    await i18n.changeLanguage('cimode');
    renderHook(() => useDeviceLocale());

    await act(async () => {
      emitAppState(handlers, 'active');
      await Promise.resolve();
    });

    expect(i18n.language).toBe(DEFAULT_LOCALE);
  });

  it('ignores transitions that are not to the foreground', async () => {
    await i18n.changeLanguage('cimode');
    renderHook(() => useDeviceLocale());

    await act(async () => {
      emitAppState(handlers, 'background');
      emitAppState(handlers, 'inactive');
      await Promise.resolve();
    });

    expect(i18n.language).toBe('cimode');
  });

  it('does not re-read when the language is already correct', async () => {
    renderHook(() => useDeviceLocale());
    const changeLanguage = jest.spyOn(i18n, 'changeLanguage');

    await act(async () => {
      emitAppState(handlers, 'active');
      await Promise.resolve();
    });

    // A plain foreground must not re-render every `useTranslation` consumer.
    expect(changeLanguage).not.toHaveBeenCalled();
  });

  it('removes its AppState subscription on unmount', () => {
    const { unmount } = renderHook(() => useDeviceLocale());
    unmount();
    expect(removes).toBe(1);
  });
});
