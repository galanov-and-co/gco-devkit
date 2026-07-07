import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useTheme } from '@/theme';
import { Sentry, initSentry } from '@/utils/sentry';

// Initialize crash reporting before the app renders. No-op (no network) until a
// DSN is set via EXPO_PUBLIC_SENTRY_DSN (design §5.16).
initSentry();

/**
 * Root layout. Expo Router route files stay a thin composition layer — they
 * wire navigation and import from module barrels (`@/modules/*`) and shared
 * token/util modules only, never reaching into module internals (design §5.5).
 */
function RootLayout() {
  const { scheme, colors } = useTheme();
  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          contentStyle: { backgroundColor: colors.background },
        }}
      />
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
    </>
  );
}

// `Sentry.wrap` adds the error boundary + touch/navigation instrumentation.
export default Sentry.wrap(RootLayout);
