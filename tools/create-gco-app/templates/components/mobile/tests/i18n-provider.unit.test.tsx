/**
 * The language provider, the picker and the link hook, with the device, the
 * kept choice and `I18nManager` mocked. Catalogs are the English one with the
 * language's tag in front of each message, so the test does not depend on
 * which languages are translated yet.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Alert, AppState, I18nManager, Text } from 'react-native';
import type { AppStateStatus } from 'react-native';

import {
  I18nProvider,
  LanguagePicker,
  languageEntries,
  useI18n,
  useLanguageLink,
} from '@/utils/i18n';
import type * as Catalogs from '@/utils/i18n/catalogs';
import type * as IntlData from '@/utils/i18n/intl-data';
import type { StoredLanguage } from '@/utils/i18n/storage';

let mockStored: StoredLanguage = {};
let mockDevice = ['en-US'];
let mockUnloadable: string | undefined;

jest.mock('@/utils/i18n/storage', () => ({
  readStored: () => mockStored,
  writeStored: jest.fn((change: StoredLanguage) => {
    mockStored = { ...mockStored, ...change };
  }),
}));
jest.mock('expo-localization', () => ({
  getLocales: () => mockDevice.map((languageTag) => ({ languageTag })),
}));
jest.mock('@/utils/i18n/catalogs', () => {
  const english = jest.requireActual<typeof Catalogs>('@/utils/i18n/catalogs').loadCatalog('en');
  return {
    loadCatalog: (locale: string) =>
      Object.fromEntries(
        Object.entries(english ?? {}).map(([key, message]) => [
          key,
          typeof message === 'string' && locale !== 'en' ? `${locale}:${message}` : message,
        ]),
      ),
  };
});
jest.mock('@/utils/i18n/intl-data', () => {
  const actual = jest.requireActual<typeof IntlData>('@/utils/i18n/intl-data');
  return {
    loadIntlData: (locale: string) => {
      if (locale === mockUnloadable) throw new Error(`no Intl data for ${locale}`);
      actual.loadIntlData(locale);
    },
  };
});

const { writeStored } = jest.requireMock<{ writeStored: jest.Mock }>('@/utils/i18n/storage');
jest.spyOn(I18nManager, 'allowRTL').mockImplementation(() => undefined);
const forceRTL = jest.spyOn(I18nManager, 'forceRTL').mockImplementation(() => undefined);
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);

function layoutReports(isRTL: boolean): void {
  Object.defineProperty(I18nManager, 'isRTL', { value: isRTL, configurable: true, writable: true });
}

function Title() {
  const { locale, direction, t } = useI18n();
  return <Text testID="title">{`${locale} ${direction} ${t('app.language.title')}`}</Text>;
}

function Link({ tag }: { tag: string | undefined }) {
  useLanguageLink(tag);
  return null;
}

function renderApp(children: ReactNode, restart = jest.fn(() => Promise.resolve())) {
  render(
    <I18nProvider restart={restart}>
      <Title />
      {children}
    </I18nProvider>,
  );
  return restart;
}

beforeEach(() => {
  mockStored = {};
  mockDevice = ['en-US'];
  mockUnloadable = undefined;
  layoutReports(false);
  // A microtask is left real: it runs inside the task that queued it, and the
  // tests tell the two apart.
  jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
});

afterEach(() => {
  jest.useRealTimers();
});

/** Run the tasks queued behind the current one, and none that wait for a later time. */
function laterTasks(): void {
  act(() => {
    jest.advanceTimersByTime(0);
  });
}

/** Let `ms` pass. */
function later(ms: number): void {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

/** Run what the settled promises queued. */
async function settled(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

/** What a restart returns when it fails, and whether anything took the failure. */
function failing(): { readonly promise: Promise<void>; readonly taken: () => boolean } {
  let taken = false;
  const promise = {
    then(_resolved: unknown, rejected?: (reason: unknown) => void) {
      taken = typeof rejected === 'function';
      rejected?.(new Error('no restart'));
    },
  } as Promise<void>;
  return { promise, taken: () => taken };
}

describe('startup', () => {
  it('resolves the device language and pins its direction without a restart', () => {
    mockDevice = ['de-CH', 'en-US'];
    const restart = renderApp(null);
    expect(screen.getByTestId('title')).toHaveTextContent('de ltr de:Language');
    expect(forceRTL).toHaveBeenCalledWith(false);
    expect(restart).not.toHaveBeenCalled();
  });

  it('restarts once to reach the kept language’s direction', () => {
    mockStored = { language: 'ar' };
    const restart = renderApp(null);
    expect(forceRTL).toHaveBeenCalledWith(true);
    expect(writeStored).toHaveBeenCalledWith({ restartedFor: 'rtl' });
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  // On iOS a restart asked for by the task that committed the first render
  // kills the app (see `restartInOwnTask`).
  it('asks for the startup restart from a later task, never from the one that rendered', () => {
    mockStored = { language: 'ar' };
    const restart = renderApp(null);
    expect(restart).not.toHaveBeenCalled();
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('draws nothing below while the startup restart is on its way, for two seconds at most', async () => {
    mockStored = { language: 'ar' };
    renderApp(null);
    expect(screen.queryByTestId('title')).toBeNull();
    laterTasks();
    // The restart's promise resolving is not the reload: nothing is drawn for it.
    await settled();
    expect(screen.queryByTestId('title')).toBeNull();
    later(1999);
    expect(screen.queryByTestId('title')).toBeNull();
    later(1);
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('draws the app at once when the startup restart fails', async () => {
    mockStored = { language: 'ar' };
    const { promise, taken } = failing();
    renderApp(
      null,
      jest.fn(() => promise),
    );
    laterTasks();
    await settled();
    expect(taken()).toBe(true);
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('draws the app at once when the startup restart throws', async () => {
    mockStored = { language: 'ar' };
    renderApp(
      null,
      jest.fn((): Promise<void> => {
        throw new Error('no restart');
      }),
    );
    laterTasks();
    await settled();
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('stops counting the two seconds when it unmounts', () => {
    mockStored = { language: 'ar' };
    renderApp(null);
    laterTasks();
    screen.unmount();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('calls the startup restart off when it unmounts first', () => {
    mockStored = { language: 'ar' };
    const restart = renderApp(null);
    screen.unmount();
    laterTasks();
    expect(restart).not.toHaveBeenCalled();
  });

  it('does not restart again when the restart did not take, and draws the app', () => {
    mockStored = { language: 'ar', restartedFor: 'rtl' };
    const restart = renderApp(null);
    laterTasks();
    expect(restart).not.toHaveBeenCalled();
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('forgets the restart once the direction holds', () => {
    mockStored = { language: 'en', restartedFor: 'rtl' };
    renderApp(null);
    expect(writeStored).toHaveBeenCalledWith({ restartedFor: undefined });
  });

  it('turns RTL off for an Arabic device when the app resolved en', () => {
    mockDevice = ['ar-EG'];
    mockStored = { language: 'en' };
    layoutReports(true);
    const restart = renderApp(null);
    expect(forceRTL).toHaveBeenCalledWith(false);
    expect(writeStored).toHaveBeenCalledWith({ restartedFor: 'ltr' });
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

describe('the picker', () => {
  it('names each language in itself, with its own language and direction', () => {
    renderApp(<LanguagePicker />);
    for (const entry of languageEntries()) {
      const text = screen.getByText(entry.nativeName);
      expect(text.props['accessibilityLanguage']).toBe(entry.tag);
      // The app is left-to-right here: a right-to-left name goes to the layout's end.
      expect(text.props['style']).toEqual({
        writingDirection: entry.direction,
        textAlign: entry.direction === 'ltr' ? 'left' : 'right',
      });
    }
    expect(languageEntries(['ar', 'fr', 'xx'])).toEqual([
      { tag: 'ar', nativeName: 'العربية', direction: 'rtl' },
      { tag: 'fr', nativeName: 'Français', direction: 'ltr' },
      { tag: 'xx', nativeName: 'xx', direction: 'ltr' },
    ]);
  });

  it('puts each name at its own start edge in a right-to-left app too', () => {
    mockStored = { language: 'ar' };
    layoutReports(true);
    renderApp(<LanguagePicker />);
    // Both platforms mirror `left` and `right` in a right-to-left layout.
    expect(screen.getByText('العربية').props['style']).toMatchObject({ textAlign: 'left' });
    expect(screen.getByText('Français').props['style']).toMatchObject({ textAlign: 'right' });
  });

  it('scrolls, so every language stays reachable', () => {
    renderApp(<LanguagePicker />);
    expect(screen.getByTestId('language-picker').type).toBe('RCTScrollView');
  });

  it('writes its heading in the app’s direction', () => {
    renderApp(<LanguagePicker />);
    expect(screen.getByRole('header').props['style']).toEqual({ writingDirection: 'ltr' });
    fireEvent.press(screen.getByTestId('language-ar'));
    expect(screen.getByRole('header').props['style']).toEqual({ writingDirection: 'rtl' });
  });

  it('applies a same-direction language at once and keeps it', () => {
    const onChosen = jest.fn();
    renderApp(<LanguagePicker onChosen={onChosen} />);
    fireEvent.press(screen.getByTestId('language-fr'));
    expect(screen.getByTestId('title')).toHaveTextContent('fr ltr fr:Language');
    expect(writeStored).toHaveBeenCalledWith({ language: 'fr' });
    expect(onChosen).toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it('asks to restart for a language written the other way, in that language', () => {
    const restart = renderApp(<LanguagePicker />);
    fireEvent.press(screen.getByTestId('language-ar'));
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
    expect(alert).toHaveBeenCalledTimes(1);
    const [title, body, buttons] = alert.mock.calls[0] ?? [];
    expect(title).toBe('ar:Restart to change the layout');
    expect(body).toBe('ar:The app restarts to lay out its screens for this language.');
    expect(restart).not.toHaveBeenCalled();
    buttons?.[0]?.onPress?.();
    expect(writeStored).toHaveBeenCalledWith({ restartedFor: 'rtl' });
    expect(restart).not.toHaveBeenCalled();
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('takes the failure of a restart the person asked for', async () => {
    const { promise, taken } = failing();
    renderApp(
      <LanguagePicker />,
      jest.fn(() => promise),
    );
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    laterTasks();
    await settled();
    expect(taken()).toBe(true);
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('keeps the app when a restart the person asked for throws', () => {
    renderApp(
      <LanguagePicker />,
      jest.fn((): Promise<void> => {
        throw new Error('no restart');
      }),
    );
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    expect(laterTasks).not.toThrow();
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('keeps nothing when the chosen language fails to load', () => {
    mockStored = { language: 'en' };
    mockUnloadable = 'fr';
    renderApp(<LanguagePicker />);
    expect(() => fireEvent.press(screen.getByTestId('language-fr'))).toThrow('no Intl data for fr');
    expect(mockStored).toEqual({ language: 'en' });
    expect(screen.getByTestId('title')).toHaveTextContent('en ltr Language');
  });

  it('keeps a choice of the current language without re-rendering it', () => {
    renderApp(<LanguagePicker />);
    fireEvent.press(screen.getByTestId('language-en'));
    expect(writeStored).toHaveBeenCalledWith({ language: 'en' });
    expect(screen.getByTestId('title')).toHaveTextContent('en ltr Language');
  });
});

describe('the language link', () => {
  it('switches to a pseudo-locale outside production and keeps it', () => {
    renderApp(<Link tag="en-XA" />);
    expect(screen.getByTestId('title')).toHaveTextContent(/^en-XA ltr en-XA:Language$/);
    expect(writeStored).toHaveBeenCalledWith({ language: 'en-XA' });
  });

  it('ignores a missing or repeated tag', () => {
    renderApp(<Link tag={undefined} />);
    expect(writeStored).not.toHaveBeenCalled();
  });
});

describe('the device language while the app runs', () => {
  let addEventListener: jest.SpiedFunction<typeof AppState.addEventListener>;

  function foreground(): void {
    const calls = addEventListener.mock.calls;
    const listener = calls[calls.length - 1]?.[1] as (state: AppStateStatus) => void;
    act(() => listener('active'));
  }

  beforeEach(() => {
    addEventListener = jest.spyOn(AppState, 'addEventListener');
  });

  it('follows a device change when nothing was chosen', () => {
    renderApp(null);
    mockDevice = ['fr-FR'];
    foreground();
    expect(screen.getByTestId('title')).toHaveTextContent('fr ltr fr:Language');
  });

  it('keeps a chosen language over the device', () => {
    mockStored = { language: 'de' };
    renderApp(null);
    mockDevice = ['fr-FR'];
    foreground();
    expect(screen.getByTestId('title')).toHaveTextContent('de ltr de:Language');
  });
});

describe('useI18n', () => {
  it('needs the provider', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Title />)).toThrow(/needs an I18nProvider/);
  });
});
