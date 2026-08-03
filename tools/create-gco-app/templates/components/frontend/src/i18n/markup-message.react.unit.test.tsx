import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { MarkupMessageExample } from './markup-message.react.tsx';

describe('MarkupMessageExample', () => {
  it('renders catalog markup through the React Paraglide adapter', () => {
    const { container } = render(<MarkupMessageExample />);

    // The tag is the contract. Its text intentionally stays out of the test:
    // catalog wording is translator-owned and may change without changing the
    // rendering mechanism.
    expect(container.querySelector('strong')).not.toBeNull();
  });
});
