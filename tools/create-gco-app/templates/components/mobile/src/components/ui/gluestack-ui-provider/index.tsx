/**
 * gluestack-ui provider — baked into the template (mobile/styling.md §3/§4).
 *
 * Vendored from gluestack-ui v5's Uniwind variant with three owned changes:
 *   1. `mode` defaults to `"system"` (the shipped default is `'dark'`, which
 *      would force dark and violate styling.md §4).
 *   2. `ViewProps` and `ReactNode` are type-only imports (the strict config's
 *      `verbatimModuleSyntax`; under the automatic JSX runtime, JSX alone uses
 *      no `React` import).
 *   3. the redundant `setTheme` if/else is collapsed to `Uniwind.setTheme(mode)`
 *      (both upstream branches were equivalent).
 *
 * It hosts overlays/toasts and delegates light/dark to the OS via
 * `Uniwind.setTheme('system')` — it is NOT a ThemeProvider. Grow the UI kit with
 * `gluestack-ui add <component>`; never run `gluestack-ui init` (styling.md §3).
 */
import { OverlayProvider } from '@gluestack-ui/core/overlay/creator';
import { ToastProvider } from '@gluestack-ui/core/toast/creator';
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import type { ViewProps } from 'react-native';
import { Uniwind } from 'uniwind';

export type ModeType = 'light' | 'dark' | 'system';

export function GluestackUIProvider({
  mode = 'system',
  ...props
}: {
  mode?: ModeType;
  children?: ReactNode;
  style?: ViewProps['style'];
}) {
  useEffect(() => {
    Uniwind.setTheme(mode);
  }, [mode]);

  return (
    <View style={[{ flex: 1, height: '100%', width: '100%' }, props.style]}>
      <OverlayProvider>
        <ToastProvider>{props.children}</ToastProvider>
      </OverlayProvider>
    </View>
  );
}
