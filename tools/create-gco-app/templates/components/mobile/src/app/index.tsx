import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

import { Button, ButtonText } from '@/components/ui/button';
import { apiBaseUrl } from '@/utils/env';
import { runtimeT, splitAroundToken } from '@/utils/i18n';

/**
 * The file path the body message points at. Developer-facing, so it is NOT
 * translated (`portfolio/rules/i18n.md` §2) — it goes through the message as an
 * interpolation argument, and the catalog never carries a copy of it.
 */
const SOURCE_PATH = 'src/app/index.tsx';

/**
 * Welcome screen — the styling AND message exemplar for the template.
 *
 * Every user-facing string resolves through the catalog at `messages/<tag>.json`
 * (i18n.md §2: no user-facing string literal in a screen). The heading carries a
 * `testID` so the E2E flow asserts on IDENTITY rather than on copy — an
 * assertion on the rendered text breaks the moment the app ships a second
 * language, and Maestro cannot be parameterized out of it (it does not
 * interpolate `${VAR}`).
 *
 * Styled entirely with Uniwind utility classes via the `className` prop, bound
 * to the theme tokens in `src/global.css` — no `StyleSheet`, no hardcoded
 * colors or spacing (mobile/styling.md §1–§2). Light and dark resolve
 * automatically: the semantic color tokens here (`bg-background`,
 * `text-foreground`, `text-muted-foreground`, `text-primary`) switch VALUES by OS
 * color scheme through the `@variant light`/`dark` blocks in `src/global.css`, so
 * there is no ThemeProvider and no manual `useColorScheme` switch (styling.md
 * §4). Edge insets use Uniwind's safe-area utility (`p-safe-offset-lg` = the
 * device safe inset + the `lg` spacing token); those insets are fed to Uniwind
 * by the `SafeAreaListener` wired once in `_layout.tsx` (the OSS build does not
 * auto-track them), so this needs no `SafeAreaView` wrapper.
 *
 * For richer UI, compose the baked-in gluestack-ui components instead of
 * hand-rolling primitives (styling.md §3) — the `<Button>` below ships by
 * default. Add more with `gluestack-ui add <component>` (they land in
 * `@/components/ui`); never run `gluestack-ui init`.
 */
export default function HomeScreen() {
  const { t, i18n } = useTranslation();
  // The title and the API caption go through the message runtime (`@/utils/i18n/runtime`).
  const rt = runtimeT(i18n.language);

  return (
    <View className="flex-1 items-center justify-center gap-md bg-background p-safe-offset-lg">
      <Text testID="welcome-heading" className="text-title font-semibold text-foreground">
        {rt('home.title')}
      </Text>
      <Text className="text-body text-center text-muted-foreground">
        {splitAroundToken(t('home.body', { path: SOURCE_PATH }), SOURCE_PATH).map((part, index) =>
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
        <ButtonText>{t('home.cta')}</ButtonText>
      </Button>
      <Text className="text-caption text-muted-foreground">
        {rt('home.apiCaption', { apiBaseUrl })}
      </Text>
    </View>
  );
}
