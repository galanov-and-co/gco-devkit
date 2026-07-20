import { render, screen, fireEvent } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';

import Counter from './Counter.svelte';

describe('Counter island', () => {
  it('renders the initial count', () => {
    render(Counter);

    expect(screen.getByRole('button')).toHaveTextContent('Count: 0');
  });

  it('increments the count when clicked', async () => {
    render(Counter);
    const button = screen.getByRole('button');

    await fireEvent.click(button);

    expect(button).toHaveTextContent('Count: 1');
  });

  it('renders a custom label prop', () => {
    render(Counter, { label: 'Score' });

    expect(screen.getByRole('button')).toHaveTextContent('Score: 0');
  });
});
