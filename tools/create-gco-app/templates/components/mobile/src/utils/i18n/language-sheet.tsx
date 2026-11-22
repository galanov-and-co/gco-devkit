/**
 * The language sheet: every language a person can choose, over the screen they
 * are on, with a search. `LanguageTrigger` opens it.
 *
 * Its rows and their order are `sheetRows`'s (`sheet-rows.ts`); search is
 * `searchLanguages`, the website's ranking.
 *
 * React Native's `Text` has no `lang` prop: `accessibilityLanguage` is what
 * tells VoiceOver which voice reads a name. Each own name takes its own
 * `writingDirection`, and sits at the start edge of its own direction on both
 * platforms: `writingDirection` alone does that on iOS only, since Android has
 * no such style and aligns every text by the layout. So a name written against
 * the app's direction is also aligned to the layout's end (`right`, which React
 * Native mirrors on a `Text` in a right-to-left layout), and the others to its
 * start.
 *
 * A press switches the language through the provider and closes the sheet; a
 * language written the other way raises the provider's restart alert.
 */
import { searchLanguages } from '@galanov-and-co/i18n/picker';
import { useEffect, useMemo, useState } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Button, ButtonText } from '@/components/ui/button';

import { deviceTags, useI18n } from './provider';
import { sheetRows } from './sheet-rows';
import { readStored } from './storage';

export interface LanguageSheetProps {
  /** Whether the sheet is open. */
  readonly visible: boolean;
  /** Called when the sheet asks to close: its close button, Android's back, VoiceOver's escape, a press outside or a choice. */
  readonly onClose: () => void;
}

/**
 * A value read when the sheet opens and kept while it closes, so its rows do
 * not reorder as it slides away after a choice; the next open reads it again.
 */
function useReadOnOpen<V>(visible: boolean, read: () => V, closed: V): V {
  const [value, setValue] = useState<V>(() => (visible ? read() : closed));
  const [wasVisible, setWasVisible] = useState(visible);
  if (visible !== wasVisible) {
    setWasVisible(visible);
    if (visible) setValue(read());
  }
  return value;
}

const NONE: readonly string[] = [];

/** The device's languages, read on each open (`useReadOnOpen`). */
export function useDeviceOnOpen(visible: boolean): readonly string[] {
  return useReadOnOpen(visible, deviceTags, NONE);
}

/** The language the person chose, if any, read on each open (`useReadOnOpen`). */
export function useChosenOnOpen(visible: boolean): string | undefined {
  return useReadOnOpen(visible, () => readStored().language, undefined);
}

export function LanguageSheet({ visible, onClose }: LanguageSheetProps) {
  const { locale, direction, t, setLanguage } = useI18n();
  const [query, setQuery] = useState('');
  const device = useDeviceOnOpen(visible);
  const chosen = useChosenOnOpen(visible);
  const rows = useMemo(() => sheetRows(locale, t, device, chosen), [locale, t, device, chosen]);
  const shown = useMemo(() => searchLanguages(rows, query), [rows, query]);
  const empty = shown.length === 0;

  // iOS has no live region: the status is announced when it fills. Android's
  // live region speaks the change of the status's text.
  useEffect(() => {
    if (Platform.OS === 'ios' && visible && empty)
      AccessibilityInfo.announceForAccessibility(t('app.picker.empty'));
  }, [visible, empty, t]);

  // The sheet always opens unfiltered, however it last closed.
  const close = (): void => {
    setQuery('');
    onClose();
  };

  return (
    <Modal
      testID="language-modal"
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={close}
    >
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
          onAccessibilityEscape={close}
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
              style={{ writingDirection: direction }}
              className="min-h-11 rounded-md border border-input px-md text-body text-foreground placeholder:text-muted-foreground"
            />
          </View>
          <View className="flex-1">
            <FlatList
              testID="language-list"
              accessibilityRole="radiogroup"
              data={shown}
              keyExtractor={(row) => row.tag}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="on-drag"
              contentContainerClassName="px-lg pb-safe-offset-md"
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
                      // React Native's `textAlign` has no `start` or `end`, and on a `Text` mirrors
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
            {/* Mounted while the sheet is open, its text set only when nothing matches: Android's
                live region speaks a change to an attached view, not a view that arrives with its
                text. It overlays the list's top, so its empty line takes no room above the rows;
                the wrapping `View` lets presses through to them, which a `Text` does not on Android. */}
            <View
              testID="language-status-overlay"
              style={{ pointerEvents: 'none' }}
              className="absolute inset-x-0 top-0"
            >
              <Text
                testID="language-status"
                role="status"
                accessibilityLiveRegion="polite"
                accessible={empty}
                style={{ writingDirection: direction }}
                className="px-lg py-md text-body text-muted-foreground"
              >
                {empty ? t('app.picker.empty') : ''}
              </Text>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
