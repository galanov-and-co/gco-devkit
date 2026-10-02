/**
 * The in-app language picker: every language a person can choose, each named
 * in itself (the registry's `nativeName`) and rendered as that language's own
 * text, with its own `writingDirection` and accessibility language, whatever
 * the app's language is. React Native's `Text` has no `lang` prop;
 * `accessibilityLanguage` is what tells VoiceOver which voice reads it.
 */
import { getLanguage } from '@galanov-and-co/i18n/registry';
import type { Direction } from '@galanov-and-co/i18n/registry';
import { Pressable, Text, View } from 'react-native';

import { USER_FACING_LOCALES } from './locales';
import { useI18n } from './provider';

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
  const { locale, t, setLanguage } = useI18n();
  return (
    <View className="flex-1 gap-md bg-background p-safe-offset-lg">
      <Text accessibilityRole="header" className="text-title font-semibold text-foreground">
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
            style={{ writingDirection: entry.direction }}
            className={
              entry.tag === locale ? 'text-body text-primary' : 'text-body text-foreground'
            }
          >
            {entry.nativeName}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
