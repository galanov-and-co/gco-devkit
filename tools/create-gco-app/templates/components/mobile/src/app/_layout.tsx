import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useTheme } from '@/theme';

/**
 * Root layout. Expo Router route files stay a thin composition layer — they
 * wire navigation and import from module barrels (`@/modules/*`) and shared
 * token/util modules only, never reaching into module internals (design §5.5).
 */
export default function RootLayout() {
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
