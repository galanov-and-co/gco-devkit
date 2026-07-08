/**
 * RNTL render smoke test — proves the jest-expo + React Native Testing Library
 * render pipeline works end to end in a fresh scaffold (design §5.3). Renders a
 * small themed component rather than a route so it needs no navigation context.
 */
import { render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { useTheme } from '@/theme';

function Greeting() {
  const { colors } = useTheme();
  return <Text style={{ color: colors.text }}>Hello from mobile</Text>;
}

describe('render smoke', () => {
  it('renders a themed component', () => {
    render(<Greeting />);
    expect(screen.getByText('Hello from mobile')).toBeTruthy();
  });
});
