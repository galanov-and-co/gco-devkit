/**
 * gluestack-ui Button render-smoke (mobile/styling.md §3). Proves the baked-in
 * compose path works end to end in a fresh scaffold: `tva` + `withUniwind` +
 * gluestack-core render `<Button><ButtonText/>` under jest and the text is
 * queryable. This catches a missing/misordered worklets babel plugin or an
 * incomplete jest ESM transform that type-checking and lint miss.
 *
 * Kept install-light on purpose: Button needs no provider (`useStyleContext` has
 * a default) and no `@legendapp/motion`/reanimated — do NOT render the provider
 * here (that pulls the motion → reanimated stack and needs extra jest setup).
 */
import { render, screen } from '@testing-library/react-native';

import { Button, ButtonText } from '@/components/ui/button';

describe('gluestack Button render smoke', () => {
  it('renders <Button><ButtonText/> and exposes its text', async () => {
    await render(
      <Button>
        <ButtonText>Get started</ButtonText>
      </Button>,
    );
    expect(screen.getByText('Get started')).toBeTruthy();
  });

  it('keeps the label on one line unless the caller says otherwise', async () => {
    // Android painted a label changed while mounted wrapped at the old label's
    // width, and the one-line box hid the second line (a Hindi label lost a word).
    await render(
      <Button>
        <ButtonText>Get started</ButtonText>
        <ButtonText numberOfLines={2}>Two lines</ButtonText>
      </Button>,
    );
    expect(screen.getByText('Get started').props).toMatchObject({ numberOfLines: 1 });
    expect(screen.getByText('Two lines').props).toMatchObject({ numberOfLines: 2 });
  });

  it('centres the label, so a wrapped one sits where a one-line one does', async () => {
    await render(
      <Button>
        <ButtonText numberOfLines={2}>A label long enough to wrap</ButtonText>
      </Button>,
    );
    const { className } = screen.getByText('A label long enough to wrap').props as {
      className?: string;
    };
    expect(className?.split(/\s+/)).toContain('text-center');
  });
});
