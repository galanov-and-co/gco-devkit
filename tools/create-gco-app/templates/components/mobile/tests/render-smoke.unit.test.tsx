/**
 * RNTL render smoke test — proves the jest-expo + React Native Testing Library
 * render pipeline works end to end in a fresh scaffold (design §5.3). Renders a
 * small Uniwind-styled component rather than a route so it needs no navigation
 * context. `className` is inert under jest (Uniwind's styles are computed by the
 * Metro build, not the test runtime); this asserts the component tree renders
 * and its text is queryable — the styling engine itself is validated on device.
 */
import { render, screen } from '@testing-library/react-native';
import { Text, View } from 'react-native';

function Greeting() {
  return (
    <View className="flex-1 bg-background">
      <Text className="text-title text-foreground">Hello from mobile</Text>
    </View>
  );
}

describe('render smoke', () => {
  it('renders a className-styled component', () => {
    render(<Greeting />);
    expect(screen.getByText('Hello from mobile')).toBeTruthy();
  });
});
