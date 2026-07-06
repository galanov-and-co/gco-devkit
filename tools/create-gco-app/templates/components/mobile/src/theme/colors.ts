/**
 * Typed color tokens — the mobile analog of the frontend's design-token
 * source of truth (design §5.7). RN has no CSS, so tokens live in TS and are
 * consumed via `StyleSheet`. Extend per app; keep light/dark in lockstep.
 */
export const palette = {
  light: {
    text: '#11181C',
    textMuted: '#687076',
    background: '#ffffff',
    surface: '#f2f4f5',
    tint: '#2f6f91',
    border: '#e6e8eb',
  },
  dark: {
    text: '#ECEDEE',
    textMuted: '#9BA1A6',
    background: '#151718',
    surface: '#1f2224',
    tint: '#7cc4e6',
    border: '#2a2d2e',
  },
} as const;

export type ColorScheme = keyof typeof palette;
export type ColorToken = keyof (typeof palette)['light'];
/** The active token→value map for one scheme (widened from the literals). */
export type ThemeColors = { readonly [K in ColorToken]: string };
