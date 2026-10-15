/**
 * The in-app language picker: every language a person can choose, each named
 * in itself (the registry's `nativeName`) and rendered as that language's own
 * text, with its own `writingDirection` and accessibility language, whatever
 * the app's language is. React Native's `Text` has no `lang` prop;
 * `accessibilityLanguage` is what tells VoiceOver which voice reads it.
 *
 * The list scrolls: the default spec ships more languages than a screen holds.
 * The heading takes the app's own direction as its `writingDirection`: iOS
 * aligns text by its writing direction, not by the layout's, so without it an
 * Arabic heading sits on the left of a right-to-left screen.
 *
 * Each name sits at the start edge of its own direction, on both platforms.
 * `writingDirection` alone does that on iOS only: Android has no such style and
 * aligns every text by the layout. So a name written against the app's
 * direction is also aligned to the layout's end, and the others to its start.
 * The web's list starts every name at the page's start edge instead, because
 * its names share a row and two that face each other meet across the gap; in
 * this one-column list no name has a neighbour beside it.
 */
import { getLanguage } from '@galanov-and-co/i18n/registry';
import type { Direction } from '@galanov-and-co/i18n/registry';
import { Pressable, ScrollView, Text } from 'react-native';

import { USER_FACING_LOCALES } from './locales';
import { useI18n } from './provider';
import { withScriptMetrics } from './type-metrics';

export interface LanguageEntry {
  readonly tag: string;
  readonly nativeName: string;
  readonly direction: Direction;
}

/** The picker's entries, in the order the spec ships them. */
export function languageEntries(tags: readonly string[] = USER_FACING_LOCALES): LanguageEntry[] {
  return tags.map((tag) => {
    const language = getLanguage(tag);
    return {
      tag,
      nativeName: language?.nativeName ?? tag,
      direction: language?.direction ?? 'ltr',
    };
  });
}

export function LanguagePicker({ onChosen }: { readonly onChosen?: () => void }) {
  const { locale, direction, t, setLanguage } = useI18n();
  return (
    <ScrollView
      testID="language-picker"
      className="flex-1 bg-background"
      contentContainerClassName="gap-md p-safe-offset-lg"
    >
      <Text
        accessibilityRole="header"
        style={{ writingDirection: direction }}
        className={withScriptMetrics('text-title font-semibold text-foreground', locale)}
      >
        {t('app.language.title')}
      </Text>
      {languageEntries().map((entry) => (
        <Pressable
          key={entry.tag}
          testID={`language-${entry.tag}`}
          accessibilityRole="radio"
          accessibilityState={{ checked: entry.tag === locale }}
          onPress={() => {
            setLanguage(entry.tag);
            onChosen?.();
          }}
          className="py-sm"
        >
          <Text
            accessibilityLanguage={entry.tag}
            // React Native's `textAlign` has no `start` or `end`, and mirrors
            // `left` and `right` in a right-to-left layout: `left` is the layout's start.
            style={{
              writingDirection: entry.direction,
              textAlign: entry.direction === direction ? 'left' : 'right',
            }}
            className={
              entry.tag === locale ? 'text-body text-primary' : 'text-body text-foreground'
            }
          >
            {entry.nativeName}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
