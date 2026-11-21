import { useState } from 'react';
import { Text, View } from 'react-native';

import { Button, ButtonText } from '@/components/ui/button';
import { apiOrigin } from '@/utils/env';
import { LanguageSheet, splitAroundToken, useI18n } from '@/utils/i18n';

/**
 * The file path the body message points at. Developer-facing, so it is NOT
 * translated (`portfolio/rules/i18n.md` §2) — it goes through the message as an
 * interpolation argument, and the catalog never carries a copy of it.
 */
const SOURCE_PATH = 'src/app/index.tsx';

/**
 * Welcome screen — the styling AND message exemplar for the template.
 *
 * Every user-facing string resolves through the product catalog
 * (`i18n/en.json`, keys `app.*`; i18n.md §2: no user-facing string literal in a
 * screen). `t` wraps each interpolated value in Unicode isolates, so a path or
 * URL keeps its own direction inside a right-to-left sentence. The heading
 * carries a `testID` so the E2E flow asserts on IDENTITY rather than on copy.
 *
 * Styled entirely with Uniwind utility classes via the `className` prop, bound
 * to the theme tokens in `src/global.css` — no `StyleSheet`, no hardcoded
 * colors or spacing (mobile/styling.md §1–§2). No `letterSpacing` and no
 * `tracking-*` class: iOS spaces Arabic letters apart and breaks their joins.
 * Edge insets use Uniwind's safe-area utility (`p-safe-offset-lg`), fed by the
 * `SafeAreaListener` wired once in `_layout.tsx`.
 *
 * On any screen, a centred text takes its container's width (`self-stretch
 * text-center`) or is held to one line; it is never left as wide as its own
 * text. Android sizes such a box to the text's measured one-line width and then
 * breaks the text again inside it, and for some right-to-left strings the
 * second pass wants a pixel more: the last word moves to a second line the
 * one-line box hides. A box given its width measures and draws against the same
 * width. Here every text is stretched and centred, and the button's label is
 * held to one line (`ButtonText`).
 *
 * The language trigger opens the language sheet (`@/utils/i18n`) over this
 * screen; a person changes language where they are, never on a screen of its
 * own.
 *
 * For richer UI, compose the baked-in gluestack-ui components instead of
 * hand-rolling primitives (styling.md §3). Add more with `gluestack-ui add
 * <component>` (they land in `@/components/ui`); never run `gluestack-ui init`.
 */
export default function HomeScreen() {
  const { t } = useI18n();
  const [choosingLanguage, setChoosingLanguage] = useState(false);

  return (
    <View className="flex-1 items-center justify-center gap-md bg-background p-safe-offset-lg">
      <Text
        testID="welcome-heading"
        className="self-stretch text-center text-title font-semibold text-foreground"
      >
        {t('app.home.title')}
      </Text>
      <Text className="self-stretch text-center text-body text-muted-foreground">
        {splitAroundToken(t('app.home.body', { path: SOURCE_PATH }), SOURCE_PATH).map(
          (part, index) =>
            part === SOURCE_PATH ? (
              <Text key={index} className="text-primary">
                {part}
              </Text>
            ) : (
              part
            ),
        )}
      </Text>
      <Button>
        <ButtonText>{t('app.home.cta')}</ButtonText>
      </Button>
      <Text className="self-stretch text-center text-caption text-muted-foreground">
        {t('app.home.apiCaption', { apiBaseUrl: apiOrigin })}
      </Text>
      <Button testID="language-trigger" variant="outline" onPress={() => setChoosingLanguage(true)}>
        <ButtonText>{t('app.picker.label')}</ButtonText>
      </Button>
      <LanguageSheet visible={choosingLanguage} onClose={() => setChoosingLanguage(false)} />
    </View>
  );
}
