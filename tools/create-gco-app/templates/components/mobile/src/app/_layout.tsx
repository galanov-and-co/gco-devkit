// This must remain the first application import: the React Native polyfills
// install the Intl constructors before Expo Router imports app modules. Each
// language's FormatJS data is registered when it becomes active
// (`loadIntlData`, written by `gco-i18n sync`), never all at startup.
import '@galanov-and-co/i18n/polyfill/react-native';
// `formatDate` accepts named time zones, so ship FormatJS's compact golden
// time-zone data rather than relying on platform ICU data.
import '@formatjs/intl-datetimeformat/add-golden-tz.js';

// The Tailwind token entry. Metro's `withUniwindConfig({ cssEntryFile })` tells
// Uniwind WHERE the tokens live; this import is what puts them in the bundle's
// module graph (mobile/styling.md §1). Without it the bundle carries no token
// values at all and `src/uniwind-types.d.ts` is never generated — `expo export`
// still exits 0 and prints nothing, so the failure is silent by construction.
import '../global.css';

import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaListener } from 'react-native-safe-area-context';
import { Uniwind } from 'uniwind';

import { GluestackUIProvider } from '@/components/ui/gluestack-ui-provider';
import { configureApiClients } from '@/utils/api-clients';
import { apiOrigin } from '@/utils/env';
import { I18nProvider } from '@/utils/i18n';
import { Sentry, initSentry } from '@/utils/sentry';

// Initialize crash reporting before the app renders. No-op (no network) until a
// DSN is set via EXPO_PUBLIC_SENTRY_DSN.
initSentry();

// Every generated API client requests the origin under its own route prefix.
configureApiClients(apiOrigin);

/**
 * Root layout. Expo Router route files stay a thin composition layer — they
 * wire navigation and import from module barrels (`@/modules/*`) and shared
 * util modules only, never reaching into module internals (mobile/code-quality.md §5).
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
 * `I18nProvider` resolves the language (the stored choice, then the device's,
 * through the registry), loads that language's catalog and `Intl` data, and
 * sets the layout direction from it (`@/utils/i18n`). It draws nothing below
 * it while a startup restart for the layout direction is pending: until the
 * app restarts, or for two seconds after it asks, or until the restart fails,
 * whichever comes first.
 */
function RootLayout() {
  return (
    <SafeAreaListener onChange={({ insets }) => Uniwind.updateInsets(insets)}>
      <I18nProvider>
        <GluestackUIProvider mode="system">
          <Stack screenOptions={{ headerShown: false }} />
          <StatusBar style="auto" />
        </GluestackUIProvider>
      </I18nProvider>
    </SafeAreaListener>
  );
}

// `Sentry.wrap` adds the error boundary + touch/navigation instrumentation.
export default Sentry.wrap(RootLayout);
