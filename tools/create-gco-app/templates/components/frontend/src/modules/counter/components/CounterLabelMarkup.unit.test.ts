import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';

import CounterLabelMarkup from './CounterLabelMarkup.svelte';

describe('CounterLabelMarkup', () => {
  it('renders catalog markup through the Svelte Paraglide adapter', () => {
    const { container } = render(CounterLabelMarkup);

    // The semantic tag, not translator-owned wording, is the contract. A raw
    // message call would render the words while silently discarding emphasis.
    expect(container.querySelector('strong')).not.toBeNull();
  });
});
