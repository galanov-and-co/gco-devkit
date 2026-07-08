import { Platform } from 'react-native';

/** Platform-native font families (design §5.7). */
export const fontFamily = Platform.select({
  ios: 'system-ui',
  android: 'sans-serif',
  default: 'sans-serif',
});

/** Type scale (points). */
export const fontSize = {
  caption: 13,
  body: 16,
  subtitle: 20,
  title: 28,
} as const;

export type FontSizeToken = keyof typeof fontSize;
