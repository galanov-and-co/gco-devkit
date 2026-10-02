import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';

import Counter from './Counter.svelte';

const label = 'Score';

describe('Counter island', () => {
  it('renders the initial count', () => {
    render(Counter, { label });

    expect(screen.getByRole('button')).toHaveTextContent(`${label}: 0`);
  });

  it('increments the count when clicked', async () => {
    render(Counter, { label });
    const button = screen.getByRole('button');

    await fireEvent.click(button);

    expect(button).toHaveTextContent(`${label}: 1`);
  });
});
