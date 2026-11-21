/**
 * The language sheet: every language a person can choose, over the screen they
 * are on, with a search. The home screen's trigger opens it.
 *
 * Its rows are `pickerRows`'s, the website picker's: one per shipped language,
 * pseudo-locales left out, each named in itself (the registry's `nativeName`)
 * and in the app's language, the second read from the active built catalog's
 * `language.<tag>` names. Search is `searchLanguages`, the website's ranking.
 * The device's languages that the app ships come first, as the browser's do
 * on the web.
 *
 * React Native's `Text` has no `lang` prop: `accessibilityLanguage` is what
 * tells VoiceOver which voice reads a name. Each own name takes its own
 * `writingDirection`, and sits at the start edge of its own direction on both
 * platforms: `writingDirection` alone does that on iOS only, since Android has
 * no such style and aligns every text by the layout. So a name written against
 * the app's direction is also aligned to the layout's end (`right`, which React
 * Native mirrors in a right-to-left layout), and the others to its start.
 *
 * A press switches the language through the provider and closes the sheet; a
 * language written the other way raises the provider's restart alert.
 */
import type { T } from '@galanov-and-co/i18n';
import { searchLanguages } from '@galanov-and-co/i18n/picker';
import { pickerRows } from '@galanov-and-co/i18n/registry';
import type { Mode, PickerRow } from '@galanov-and-co/i18n/registry';
import { useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Button, ButtonText } from '@/components/ui/button';

import { LOCALES } from './locales';
import { MODE } from './mode';
import { deviceTags, useI18n } from './provider';
import { linkedLanguage } from './resolve';

/** How many of the device's languages may move to the top, as on the web. */
const SUGGESTED = 4;

/**
 * The sheet's rows for the app in `page`: `pickerRows` over the shipped
 * languages, then the rows of the first four of the device's languages moved
 * to the top, in the device's order. A device language that matches no shipped
 * one, so that the matcher would answer English for it, moves nothing.
 */
export function sheetRows(
  page: string,
  t: T,
  device: readonly string[],
  mode: Mode = MODE,
): PickerRow[] {
  const rows = pickerRows({ page, shipped: LOCALES, t });
  const leading = device
    .slice(0, SUGGESTED)
    .map((tag) => linkedLanguage(tag, mode))
    .map((tag) => rows.find((row) => row.tag === tag))
    .filter((row) => row !== undefined);
  return [...new Set([...leading, ...rows])];
}

export interface LanguageSheetProps {
  /** Whether the sheet is open. */
  readonly visible: boolean;
  /** Called when the sheet asks to close: its close button, Android's back, a press outside or a choice. */
  readonly onClose: () => void;
}

export function LanguageSheet({ visible, onClose }: LanguageSheetProps) {
  const { locale, direction, t, setLanguage } = useI18n();
  const [query, setQuery] = useState('');
  const rows = useMemo(() => sheetRows(locale, t, deviceTags()), [locale, t]);
  const shown = useMemo(() => searchLanguages(rows, query), [rows, query]);
  const empty = shown.length === 0;

  // iOS has no live region: the status is announced when it appears.
  useEffect(() => {
    if (visible && empty) AccessibilityInfo.announceForAccessibility(t('app.picker.empty'));
  }, [visible, empty, t]);

  // The sheet always opens unfiltered, however it last closed.
  const close = (): void => {
    setQuery('');
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardAvoidingView
        behavior="padding"
        className="flex-1 bg-background/80 pt-safe-offset-2xl"
      >
        <Pressable
          testID="language-sheet-outside"
          accessible={false}
          onPress={close}
          className="absolute inset-0"
        />
        <View
          testID="language-sheet"
          accessibilityViewIsModal
          className="flex-1 gap-md rounded-t-lg border border-border bg-popover pt-md"
        >
          <View className="flex-row items-center gap-md px-lg">
            <Text
              accessibilityRole="header"
              style={{ writingDirection: direction }}
              className="flex-1 text-subtitle font-semibold text-popover-foreground"
            >
              {t('app.picker.label')}
            </Text>
            <Button testID="language-close" variant="ghost" onPress={close}>
              <ButtonText>{t('app.picker.close')}</ButtonText>
            </Button>
          </View>
          <View className="px-lg">
            <TextInput
              testID="language-search"
              accessibilityLabel={t('app.picker.search')}
              placeholder={t('app.picker.search')}
              value={query}
              onChangeText={setQuery}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
              returnKeyType="search"
              style={{ writingDirection: direction, textAlign: 'left' }}
              className="min-h-11 rounded-md border border-input px-md text-body text-foreground placeholder:text-muted-foreground"
            />
          </View>
          <FlatList
            testID="language-list"
            accessibilityRole="radiogroup"
            data={shown}
            keyExtractor={(row) => row.tag}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            contentContainerClassName="px-lg pb-safe-offset-md"
            ListEmptyComponent={
              <Text
                testID="language-empty"
                role="status"
                accessibilityLiveRegion="polite"
                style={{ writingDirection: direction }}
                className="py-md text-body text-muted-foreground"
              >
                {t('app.picker.empty')}
              </Text>
            }
            renderItem={({ item: row }) => (
              <Pressable
                testID={`language-${row.tag}`}
                accessibilityRole="radio"
                accessibilityState={{ checked: row.current }}
                onPress={() => {
                  setLanguage(row.tag);
                  close();
                }}
                className="min-h-11 flex-row items-center gap-md border-b border-border py-sm"
              >
                <View className="flex-1">
                  <Text
                    accessibilityLanguage={row.tag}
                    // React Native's `textAlign` has no `start` or `end`, and mirrors
                    // `left` and `right` in a right-to-left layout: `left` is the layout's start.
                    style={{
                      writingDirection: row.dir,
                      textAlign: row.dir === direction ? 'left' : 'right',
                    }}
                    className="text-body text-popover-foreground"
                  >
                    {row.own}
                  </Text>
                  {row.name === row.own ? null : (
                    <Text
                      accessibilityLanguage={row.nameLang ?? locale}
                      style={{ writingDirection: direction, textAlign: 'left' }}
                      className="text-caption text-muted-foreground"
                    >
                      {row.name}
                    </Text>
                  )}
                </View>
                <View className="size-5 items-center justify-center rounded-full border-2 border-primary">
                  {row.current ? <View className="size-2.5 rounded-full bg-primary" /> : null}
                </View>
              </Pressable>
            )}
          />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
