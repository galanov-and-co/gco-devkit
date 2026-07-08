import { useColorScheme } from 'react-native';

import { palette } from './colors';
import type { ColorScheme, ThemeColors } from './colors';

export interface Theme {
  /** The resolved scheme (`useColorScheme()` may return null → defaults light). */
  scheme: ColorScheme;
  /** Active color tokens for the resolved scheme. */
  colors: ThemeColors;
}

/**
 * Resolve the active theme from the OS color scheme. `useColorScheme()` can
 * return `null` (unknown) — treat that as light. This is the single, testable
 * piece of theme logic the template ships (design §5.7).
 */
export function useTheme(): Theme {
  const scheme: ColorScheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  return { scheme, colors: palette[scheme] };
}
