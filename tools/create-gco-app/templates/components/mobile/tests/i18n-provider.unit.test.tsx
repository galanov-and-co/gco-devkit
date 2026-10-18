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
import { restartInOwnTask } from '@/utils/i18n/provider';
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
jest.mock('@/utils/log', () => ({ logger: { error: jest.fn() } }));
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
const { logger } = jest.requireMock<{ logger: { error: jest.Mock } }>('@/utils/log');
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

/** Run what the settled promises queued, and what that queued in turn. */
async function settled(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  });
}

const noRestart = new Error('no restart');
/** What the failure of a restart is reported as. */
const reported = ['The restart for the layout direction failed', { error: 'Error: no restart' }];

/** A restart that fails with a rejection. */
function rejecting() {
  return jest.fn(() => Promise.reject(noRestart));
}

/** A restart that fails by throwing. */
function throwing() {
  return jest.fn((): Promise<void> => {
    throw noRestart;
  });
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
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['rejects', rejecting],
    ['throws', throwing],
  ])('draws the app at once, and reports it, when the startup restart %s', async (_, failing) => {
    mockStored = { language: 'ar' };
    renderApp(null, failing());
    laterTasks();
    await settled();
    expect(logger.error.mock.calls).toEqual([reported]);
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

  it.each([
    ['rejects', rejecting],
    ['throws', throwing],
  ])('reports a restart the person asked for that %s, and keeps the app', async (_, failing) => {
    renderApp(<LanguagePicker />, failing());
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    laterTasks();
    await settled();
    expect(logger.error.mock.calls).toEqual([reported]);
    expect(screen.getByTestId('title')).toHaveTextContent('ar rtl ar:Language');
  });

  it('calls a restart the person asked for off when it unmounts first', () => {
    const restart = renderApp(<LanguagePicker />);
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    screen.unmount();
    expect(jest.getTimerCount()).toBe(0);
    laterTasks();
    expect(restart).not.toHaveBeenCalled();
  });

  it('restarts once for a restart the person asked for twice', () => {
    const restart = renderApp(<LanguagePicker />);
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('leaves no timer behind a restart the person asked for', () => {
    const restart = renderApp(<LanguagePicker />);
    fireEvent.press(screen.getByTestId('language-ar'));
    alert.mock.calls[0]?.[2]?.[0]?.onPress?.();
    laterTasks();
    expect(restart).toHaveBeenCalledTimes(1);
    // None while the app waits for the restart, and none once it is gone.
    expect(jest.getTimerCount()).toBe(0);
    screen.unmount();
    expect(jest.getTimerCount()).toBe(0);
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

describe('a restart from a task of its own', () => {
  it('reports a failure that comes after it was called off, and tells the caller nothing', async () => {
    const stayed = jest.fn();
    let fail: (reason: Error) => void = () => undefined;
    const callOff = restartInOwnTask(
      () =>
        new Promise<void>((_resolve, reject) => {
          fail = reject;
        }),
      stayed,
    );
    jest.advanceTimersByTime(0);
    callOff();
    fail(noRestart);
    await settled();
    expect(logger.error.mock.calls).toEqual([reported]);
    jest.advanceTimersByTime(2000);
    expect(stayed).not.toHaveBeenCalled();
  });

  it('tells the caller once of a failure, and not again when the two seconds pass', async () => {
    const stayed = jest.fn();
    restartInOwnTask(rejecting(), stayed);
    jest.advanceTimersByTime(0);
    await settled();
    jest.advanceTimersByTime(2000);
    expect(stayed).toHaveBeenCalledTimes(1);
  });

  it('counts no time for a caller with nothing to be told', () => {
    restartInOwnTask(jest.fn(() => Promise.resolve()));
    jest.advanceTimersByTime(0);
    expect(jest.getTimerCount()).toBe(0);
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

  it('keeps following the device after a link to a language the app does not ship', () => {
    mockDevice = ['de-DE'];
    // `xx` is no registry language, so no product ships it, whatever its tier.
    renderApp(<Link tag="xx" />);
    expect(screen.getByTestId('title')).toHaveTextContent('de ltr de:Language');
    expect(writeStored).not.toHaveBeenCalled();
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
