import { Text, View } from 'react-native';

import { apiBaseUrl } from '@/utils/env';

/**
 * Welcome screen — the styling exemplar for the template.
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
 * For richer UI, compose gluestack-ui components (Box, Button, Input, …)
 * instead of hand-rolling primitives (styling.md §3). gluestack v5 is a
 * copy-paste kit: add it per-app with `npx gluestack-ui@latest init` (choose
 * Uniwind as the styling engine), then `gluestack-ui add <component>` — unused
 * components cost nothing, so the template ships none by default (audit §3.4).
 */
export default function HomeScreen() {
  return (
    <View className="flex-1 items-center justify-center gap-md bg-background p-safe-offset-lg">
      <Text className="text-title font-semibold text-foreground">Welcome</Text>
      <Text className="text-body text-center text-muted-foreground">
        Edit <Text className="text-primary">src/app/index.tsx</Text> to get started.
      </Text>
      <Text className="text-caption text-muted-foreground">API: {apiBaseUrl}</Text>
    </View>
  );
}
