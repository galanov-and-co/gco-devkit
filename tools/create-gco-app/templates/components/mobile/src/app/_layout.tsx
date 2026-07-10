import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaListener } from 'react-native-safe-area-context';
import { Uniwind } from 'uniwind';

import { Sentry, initSentry } from '@/utils/sentry';

// Initialize crash reporting before the app renders. No-op (no network) until a
// DSN is set via EXPO_PUBLIC_SENTRY_DSN (design §5.16).
initSentry();

/**
 * Root layout. Expo Router route files stay a thin composition layer — they
 * wire navigation and import from module barrels (`@/modules/*`) and shared
 * util modules only, never reaching into module internals (design §5.5).
 *
 * Theming is handled by Uniwind (styling.md §4): screens style with `className`
 * bound to the semantic tokens in `src/global.css`, whose VALUES switch by OS
 * color scheme via the `@variant light`/`dark` blocks — so there is no
 * ThemeProvider here and no manual color-scheme switch. `StatusBar style="auto"`
 * picks light/dark bar content from the active scheme automatically.
 *
 * Safe-area insets: the open-source Uniwind build does NOT auto-track insets, so
 * its `*-safe` utilities (e.g. `p-safe-offset-lg` in `index.tsx`) read 0 until
 * they are fed. `SafeAreaListener` reports inset changes and we push them into
 * Uniwind's runtime via `Uniwind.updateInsets` — wired ONCE here, app-wide, per
 * the Uniwind docs. Expo Router already mounts the `SafeAreaProvider` this
 * listener needs.
 *
 * gluestack-ui (opt-in, copy-paste) generates its own provider when added per
 * app via `npx gluestack-ui@latest init` (select Uniwind); mount that generated
 * provider inside `SafeAreaListener` at that point.
 */
function RootLayout() {
  return (
    <SafeAreaListener onChange={({ insets }) => Uniwind.updateInsets(insets)}>
      <Stack screenOptions={{ headerShown: false }} />
      <StatusBar style="auto" />
    </SafeAreaListener>
  );
}

// `Sentry.wrap` adds the error boundary + touch/navigation instrumentation.
export default Sentry.wrap(RootLayout);
