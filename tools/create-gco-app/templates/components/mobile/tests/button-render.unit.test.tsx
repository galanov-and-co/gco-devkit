/**
 * gluestack-ui Button render-smoke (mobile/styling.md §3). Proves the baked-in
 * compose path works end to end in a fresh scaffold: `tva` + `withUniwind` +
 * gluestack-core render `<Button><ButtonText/>` under jest and the text is
 * queryable. This catches a missing/misordered worklets babel plugin or an
 * incomplete jest ESM transform that the structural checks and T3 gates miss.
 *
 * Kept install-light on purpose: Button needs no provider (`useStyleContext` has
 * a default) and no `@legendapp/motion`/reanimated — do NOT render the provider
 * here (that pulls the motion → reanimated stack and needs extra jest setup).
 */
import { render, screen } from '@testing-library/react-native';

import { Button, ButtonText } from '@/components/ui/button';

describe('gluestack Button render smoke', () => {
  it('renders <Button><ButtonText/> and exposes its text', () => {
    render(
      <Button>
        <ButtonText>Get started</ButtonText>
      </Button>,
    );
    expect(screen.getByText('Get started')).toBeTruthy();
  });
});
