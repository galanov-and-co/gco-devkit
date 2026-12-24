/**
 * The language sheet and its trigger, over the real built catalogs, with the
 * device, the kept choice and `I18nManager` mocked. One built catalog is
 * changed: German names Persian in English (`language.fallback`), so the
 * English fallback a smaller catalog carries is exercised.
 *
 * `FlatList` draws only its first rows under jest, so a row is reached by a
 * search for its tag, which brings it into them.
 *
 * No test here compares with a catalog message written as literal text
 * (`portfolio/rules/i18n.md` §9): the status is compared with the built
 * catalog's message, and each name is reached through its row's test ID and
 * compared with that row from `sheetRows`.
 */
import type { T } from '@galanov-and-co/i18n';
import type { PickerRow } from '@galanov-and-co/i18n/registry';
import { fireEvent, render, renderHook, screen, within } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import path from 'node:path';
import type { ReactNode } from 'react';
import { AccessibilityInfo, Alert, I18nManager, Platform, Text } from 'react-native';

import { I18nProvider, LanguageTrigger, useI18n } from '@/utils/i18n';
import type * as Catalogs from '@/utils/i18n/catalogs';
import { LanguageSheet, useChosenOnOpen, useDeviceOnOpen } from '@/utils/i18n/language-sheet';
import { LOCALES, USER_FACING_LOCALES } from '@/utils/i18n/locales';
import { sheetRows } from '@/utils/i18n/sheet-rows';
import type { StoredLanguage } from '@/utils/i18n/storage';

let mockStored: StoredLanguage = {};
let mockDevice = ['en-US'];

jest.mock('@/utils/i18n/storage', () => ({
  readStored: () => mockStored,
  writeStored: (change: StoredLanguage) => {
    mockStored = { ...mockStored, ...change };
  },
}));
jest.mock('expo-localization', () => ({
  getLocales: () => mockDevice.map((languageTag) => ({ languageTag })),
}));
jest.mock('@/utils/i18n/catalogs', () => {
  const actual = jest.requireActual<typeof Catalogs>('@/utils/i18n/catalogs');
  return {
    loadCatalog: (locale: string) => {
      const catalog = actual.loadCatalog(locale);
      return locale === 'de'
        ? { ...catalog, 'language.fa': 'Persian', 'language.fallback': 'fa' }
        : catalog;
    },
  };
});

jest.spyOn(I18nManager, 'allowRTL').mockImplementation(() => undefined);
jest.spyOn(I18nManager, 'forceRTL').mockImplementation(() => undefined);
const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
const announce = jest
  .spyOn(AccessibilityInfo, 'announceForAccessibility')
  .mockImplementation(() => undefined);

function layoutReports(isRTL: boolean): void {
  Object.defineProperty(I18nManager, 'isRTL', { value: isRTL, configurable: true, writable: true });
}

function Locale() {
  const { locale } = useI18n();
  return <Text testID="locale">{locale}</Text>;
}

/**
 * The rows `sheetRows` gives for the app's language under the stored choice, by
 * tag: what each row's names must be. Read before the sheet is rendered.
 */
async function rowsNow(): Promise<(tag: string) => PickerRow> {
  const { result, unmount } = await renderHook(() => useI18n(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <I18nProvider restart={() => Promise.resolve()}>{children}</I18nProvider>
    ),
  });
  const rows = new Map(
    sheetRows(result.current.locale, result.current.t, []).map((row) => [row.tag, row]),
  );
  await unmount();
  return (tag) => {
    const row = rows.get(tag);
    if (row === undefined) throw new Error(`no row for ${tag}`);
    return row;
  };
}

/** The status's message for no match, from the built English catalog. */
const EMPTY = jest.requireActual<typeof Catalogs>('@/utils/i18n/catalogs').loadCatalog('en')?.[
  'app.picker.empty'
];

async function renderSheet(onClose = jest.fn()) {
  await render(
    <I18nProvider restart={() => Promise.resolve()}>
      <Locale />
      <LanguageSheet visible onClose={onClose} />
    </I18nProvider>,
  );
  return onClose;
}

/** The tags of the rows drawn, in order. */
function listed(): string[] {
  return screen
    .queryAllByRole('radio')
    .map((row) => String(row.props['testID']).slice('language-'.length));
}

/** The test's `t`: each key's own name, and no English fallbacks. */
const keys = ((key: string) => (key === 'language.fallback' ? '' : key)) as unknown as T;

beforeEach(() => {
  mockStored = { language: 'en' };
  mockDevice = ['en-US'];
  layoutReports(false);
});

describe('the language sheet', () => {
  it('lists every shipped language less the pseudo-locales, the current one checked', async () => {
    await renderSheet();
    expect(USER_FACING_LOCALES.length).toBeGreaterThan(10);
    for (const tag of LOCALES) {
      await fireEvent.changeText(screen.getByTestId('language-search'), tag);
      const drawn = screen.queryByTestId(`language-${tag}`) !== null;
      expect([tag, drawn]).toEqual([tag, (USER_FACING_LOCALES as readonly string[]).includes(tag)]);
    }
    await fireEvent.changeText(screen.getByTestId('language-search'), 'en');
    expect(screen.getByTestId('language-en').props['accessibilityState']).toEqual({
      checked: true,
    });
    await fireEvent.changeText(screen.getByTestId('language-search'), 'de');
    expect(screen.getByTestId('language-de').props['accessibilityState']).toEqual({
      checked: false,
    });
  });

  it("puts the device's shipped languages first, in its order, and moves nothing for the others", async () => {
    mockStored = {};
    mockDevice = ['de-AT', 'xx-YY', 'fr-CA'];
    await renderSheet();
    // An unshipped language is answered with English by the matcher; English does not move up.
    const rest = sheetRows('en', keys, [])
      .map((row) => row.tag)
      .filter((tag) => tag !== 'de' && tag !== 'fr');
    expect(listed()).toEqual(['de', 'fr', ...rest].slice(0, listed().length));
    expect(listed().length).toBeGreaterThan(2);
    expect(rest[0]).not.toBe('en');
  });

  it("reads the device's languages again on each open", async () => {
    mockStored = {};
    await render(
      <I18nProvider restart={() => Promise.resolve()}>
        <LanguageTrigger />
      </I18nProvider>,
    );
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(listed()[0]).toBe('en');
    await fireEvent.press(screen.getByTestId('language-close'));
    mockDevice = ['fr-FR'];
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(listed()[0]).toBe('fr');
  });

  it("keeps the device's languages while the sheet closes", async () => {
    mockDevice = ['fr-FR'];
    const { result, rerender } = await renderHook(
      ({ visible }: { visible: boolean }) => useDeviceOnOpen(visible),
      {
        initialProps: { visible: true },
      },
    );
    expect(result.current).toEqual(['fr-FR']);
    await rerender({ visible: false });
    expect(result.current).toEqual(['fr-FR']);
  });

  it('reads the stored choice again on each open: a choice made in the sheet leads at the next', async () => {
    mockStored = {};
    await render(
      <I18nProvider restart={() => Promise.resolve()}>
        <LanguageTrigger />
      </I18nProvider>,
    );
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(listed()[0]).toBe('en');
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fr');
    await fireEvent.press(screen.getByTestId('language-fr'));
    expect(mockStored.language).toBe('fr');
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(listed()[0]).toBe('fr');
  });

  it('keeps the stored choice while the sheet closes, and reads the new one at the next open', async () => {
    mockStored = { language: 'ja' };
    const { result, rerender } = await renderHook(
      ({ visible }: { visible: boolean }) => useChosenOnOpen(visible),
      {
        initialProps: { visible: true },
      },
    );
    expect(result.current).toBe('ja');
    // A press stores a new choice and closes the sheet: the closing render keeps the order it opened with.
    mockStored = { language: 'fr' };
    await rerender({ visible: false });
    expect(result.current).toBe('ja');
    await rerender({ visible: true });
    expect(result.current).toBe('fr');
  });

  it('keeps the rows it opened with on the render after a choice, until it opens again', async () => {
    mockStored = {};
    // Held open, so the render after the press shows the rows the closing sheet would.
    await render(
      <I18nProvider restart={() => Promise.resolve()}>
        <LanguageSheet visible onClose={() => undefined} />
      </I18nProvider>,
    );
    expect(listed()[0]).toBe('en');
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fr');
    await fireEvent.press(screen.getByTestId('language-fr'));
    expect(mockStored.language).toBe('fr');
    expect(listed()[0]).toBe('en');
  });

  it("puts the chosen language first, then the device's, then the rest", async () => {
    mockStored = { language: 'ja' };
    mockDevice = ['de-AT', 'fr-CA'];
    const base = sheetRows('en', keys, []).map((row) => row.tag);
    const rows = sheetRows('en', keys, ['de-AT', 'fr-CA'], 'ja').map((row) => row.tag);
    expect(rows).toEqual([
      'ja',
      'de',
      'fr',
      ...base.filter((tag) => !['ja', 'de', 'fr'].includes(tag)),
    ]);
    // The sheet passes the stored choice.
    await renderSheet();
    expect(listed().slice(0, 3)).toEqual(['ja', 'de', 'fr']);
  });

  it("puts a chosen device language first, the device's others after it", () => {
    const base = sheetRows('en', keys, []).map((row) => row.tag);
    const rows = sheetRows('en', keys, ['de', 'fr', 'it'], 'fr').map((row) => row.tag);
    expect(rows).toEqual([
      'fr',
      'de',
      'it',
      ...base.filter((tag) => !['fr', 'de', 'it'].includes(tag)),
    ]);
  });

  it("keeps the device's order when nothing was chosen; the resolved language does not move up", () => {
    const base = sheetRows('en', keys, []).map((row) => row.tag);
    const rows = sheetRows('en', keys, ['de', 'fr']).map((row) => row.tag);
    expect(rows).toEqual(['de', 'fr', ...base.filter((tag) => tag !== 'de' && tag !== 'fr')]);
    // `page` is the resolved language: in German, German stays where the device put it.
    const inGerman = sheetRows('de', keys, ['fr', 'de']).map((row) => row.tag);
    expect(inGerman.slice(0, 2)).toEqual(['fr', 'de']);
  });

  it('moves nothing for a chosen tag the app does not ship', () => {
    const rows = sheetRows('en', keys, ['de', 'fr'], 'xx').map((row) => row.tag);
    expect(rows).toEqual(sheetRows('en', keys, ['de', 'fr']).map((row) => row.tag));
  });

  it("moves no more than four of the device's languages", () => {
    const rows = sheetRows('en', keys, ['de', 'fr', 'it', 'es', 'pl']).map((row) => row.tag);
    const unmoved = sheetRows('en', keys, ['de', 'fr', 'it', 'es']).map((row) => row.tag);
    expect(rows.slice(0, 4)).toEqual(['de', 'fr', 'it', 'es']);
    expect(rows).toEqual(unmoved);
  });

  it("takes the device's first four before the chosen row is left out: three or fewer follow it", () => {
    const base = sheetRows('en', keys, []).map((row) => row.tag);
    const rows = sheetRows('en', keys, ['de', 'fr', 'it', 'es', 'pl'], 'fr').map((row) => row.tag);
    // `pl` is the fifth: it stays at its list place.
    expect(rows).toEqual([
      'fr',
      'de',
      'it',
      'es',
      ...base.filter((tag) => !['fr', 'de', 'it', 'es'].includes(tag)),
    ]);
  });

  it('counts a device language the app does not ship among the four, so no fifth moves up', () => {
    const base = sheetRows('en', keys, []).map((row) => row.tag);
    const rows = sheetRows('en', keys, ['xx-YY', 'de', 'fr', 'it', 'es']).map((row) => row.tag);
    // `es` is the fifth tag: it stays at its list place.
    expect(rows).toEqual([
      'de',
      'fr',
      'it',
      ...base.filter((tag) => !['de', 'fr', 'it'].includes(tag)),
    ]);
  });

  it('ranks a search as the web does: a word starting with it first', async () => {
    const rowOf = await rowsNow();
    await renderSheet();
    // The start of German's name in the app's language.
    await fireEvent.changeText(screen.getByTestId('language-search'), rowOf('de').name.slice(0, 4));
    expect(listed()[0]).toBe('de');
    // `sk` starts Slovak's tag, and is inside Danish's own name: Slovak first, though Danish sorts before it.
    expect(rowOf('da').own.toLowerCase()).toContain('sk');
    await fireEvent.changeText(screen.getByTestId('language-search'), 'sk');
    // Not the second row: a product that ships Saraiki lists its tag, `skr`, between the two.
    expect(listed()[0]).toBe('sk');
    expect(listed()).toContain('da');
  });

  it('shows the empty status, announced, when nothing matches', async () => {
    await renderSheet();
    // The same element, mounted throughout, takes the message: Android's live region speaks a change.
    const before = screen.getByTestId('language-status');
    expect(before).toHaveTextContent('', { exact: true });
    // Empty, it is no element for a screen reader to land on over the rows it overlays.
    expect(before.props['accessible']).toBe(false);
    // It overlays the rows, so presses must pass through it to them.
    expect(screen.getByTestId('language-status-overlay')).toHaveStyle({ pointerEvents: 'none' });
    await fireEvent.changeText(screen.getByTestId('language-search'), 'zzz');
    expect(listed()).toEqual([]);
    const status = screen.getByTestId('language-status');
    expect(status).toBe(before);
    expect(typeof EMPTY).toBe('string');
    expect(status).toHaveTextContent(String(EMPTY), { exact: true });
    expect(status.props['role']).toBe('status');
    expect(status.props['accessibilityLiveRegion']).toBe('polite');
    expect(status.props['accessible']).toBe(true);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("leaves the empty status to Android's live region, with no announcement", async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    try {
      await renderSheet();
      await fireEvent.changeText(screen.getByTestId('language-search'), 'zzz');
      expect(screen.getByTestId('language-status')).toHaveTextContent(/\S/);
      expect(announce).not.toHaveBeenCalled();
    } finally {
      os.restore();
    }
  });

  it('switches the language and closes on a press', async () => {
    const onClose = await renderSheet();
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fr');
    await fireEvent.press(screen.getByTestId('language-fr'));
    expect(mockStored.language).toBe('fr');
    expect(screen.getByTestId('locale')).toHaveTextContent('fr');
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
    // It opens unfiltered next time.
    expect(screen.getByTestId('language-search').props['value']).toBe('');
  });

  it('raises the restart alert for a language written the other way', async () => {
    const onClose = await renderSheet();
    await fireEvent.changeText(screen.getByTestId('language-search'), 'ar');
    await fireEvent.press(screen.getByTestId('language-ar'));
    expect(mockStored.language).toBe('ar');
    expect(alert).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['its close button', () => fireEvent.press(screen.getByTestId('language-close'))],
    ["Android's back", () => fireEvent(screen.getByTestId('language-modal'), 'requestClose')],
    [
      "VoiceOver's escape",
      () => fireEvent(screen.getByTestId('language-sheet'), 'accessibilityEscape'),
    ],
    [
      'a press outside',
      () =>
        fireEvent.press(
          screen.getByTestId('language-sheet-outside', { includeHiddenElements: true }),
        ),
    ],
  ])('closes on %s and changes nothing', async (_, closeIt) => {
    const onClose = await renderSheet();
    await fireEvent.changeText(screen.getByTestId('language-search'), 'zzz');
    await closeIt();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockStored).toEqual({ language: 'en' });
    expect(screen.getByTestId('language-search').props['value']).toBe('');
  });

  it('announces each own name in its own language, and an English fallback in English', async () => {
    mockStored = { language: 'de' };
    const rowOf = await rowsNow();
    await renderSheet();
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fa');
    const persian = within(screen.getByTestId('language-fa'));
    // German's catalog names Persian through the English fallback, the test's own mock.
    expect(rowOf('fa').nameLang).toBe('en');
    const own = persian.getByText(rowOf('fa').own);
    expect(own.props['accessibilityLanguage']).toBe('fa');
    expect(own.props['style']).toEqual({ writingDirection: 'rtl', textAlign: 'right' });
    expect(persian.getByText(rowOf('fa').name).props['accessibilityLanguage']).toBe('en');
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fr');
    const french = within(screen.getByTestId('language-fr'));
    expect(french.getByText(rowOf('fr').own).props['accessibilityLanguage']).toBe('fr');
    expect(french.getByText(rowOf('fr').name).props['accessibilityLanguage']).toBe('de');
  });

  it('puts each own name at its own start edge in a right-to-left app', async () => {
    mockStored = { language: 'ar' };
    layoutReports(true);
    const rowOf = await rowsNow();
    await renderSheet();
    await fireEvent.changeText(screen.getByTestId('language-search'), 'fr');
    const french = within(screen.getByTestId('language-fr'));
    expect(french.getByText(rowOf('fr').own).props['style']).toEqual({
      writingDirection: 'ltr',
      textAlign: 'right',
    });
    expect(screen.getByRole('header').props['style']).toEqual({ writingDirection: 'rtl' });
    // A `TextInput`'s `textAlign` is not mirrored: the field sets none and keeps the layout's
    // `writingDirection`, which places its text on iOS; Android aligns it by its first strong character.
    expect(screen.getByTestId('language-search').props['style']).toEqual({
      writingDirection: 'rtl',
    });
  });
});

describe('the home screen', () => {
  it('opens the sheet over itself from its trigger', async () => {
    await renderRouter(path.resolve(__dirname, '../src/app'), { initialUrl: '/' });
    expect(screen.queryByTestId('language-sheet')).toBeNull();
    await fireEvent.press(screen.getByTestId('language-trigger'));
    expect(screen.getByTestId('language-sheet')).toBeTruthy();
    expect(screen.getByTestId('welcome-heading')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('language-close'));
    expect(screen.queryByTestId('language-sheet')).toBeNull();
  });
});
