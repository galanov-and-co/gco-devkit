/**
 * Unit test for the shipped theme logic module (design §5.7). Exercises the
 * token tables and `useTheme`'s scheme resolution.
 */
import { renderHook } from '@testing-library/react-native';

import { fontSize, palette, spacing, useTheme } from '@/theme';

describe('theme tokens', () => {
  it('exposes a spacing scale in points', () => {
    expect(spacing.md).toBe(16);
    expect(spacing.xl).toBeGreaterThan(spacing.md);
  });

  it('keeps light and dark palettes in lockstep (same token keys)', () => {
    expect(Object.keys(palette.dark).sort()).toEqual(Object.keys(palette.light).sort());
  });

  it('exposes a type scale', () => {
    expect(fontSize.title).toBeGreaterThan(fontSize.body);
  });
});

describe('useTheme', () => {
  it('resolves colors for the active color scheme', () => {
    const { result } = renderHook(() => useTheme());
    expect(['light', 'dark']).toContain(result.current.scheme);
    expect(result.current.colors).toBe(palette[result.current.scheme]);
  });
});
