import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { I18nextProvider } from 'react-i18next';
import { SafeAreaListener } from 'react-native-safe-area-context';
import { Uniwind } from 'uniwind';

import { GluestackUIProvider } from '@/components/ui/gluestack-ui-provider';
import { i18n, useDeviceLocale } from '@/utils/i18n';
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
 * gluestack-ui is baked in (styling.md §3): its provider is mounted here inside
 * `SafeAreaListener` as `<GluestackUIProvider mode="system">`. The provider hosts
 * overlays/toasts and delegates light/dark to the OS through the engine (it is
 * NOT a ThemeProvider — styling.md §4). Add more components with `gluestack-ui
 * add <component>`; never run `gluestack-ui init`.
 *
 * i18n is mounted app-wide here: `I18nextProvider` puts the message runtime in
 * context for every `useTranslation()` below it, and `useDeviceLocale()` re-reads
 * the device language on foreground transitions — the Android case, where the
 * user changes language without the app restarting (tech-stack.md §1).
 */
function RootLayout() {
  useDeviceLocale();

  return (
    <SafeAreaListener onChange={({ insets }) => Uniwind.updateInsets(insets)}>
      <I18nextProvider i18n={i18n}>
        <GluestackUIProvider mode="system">
          <Stack screenOptions={{ headerShown: false }} />
          <StatusBar style="auto" />
        </GluestackUIProvider>
      </I18nextProvider>
    </SafeAreaListener>
  );
}

// `Sentry.wrap` adds the error boundary + touch/navigation instrumentation.
export default Sentry.wrap(RootLayout);
