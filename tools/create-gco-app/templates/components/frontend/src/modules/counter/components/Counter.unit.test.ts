import { render, screen, fireEvent } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';

import Counter from './Counter.svelte';

// Last on purpose, and it stays last. `src/paraglide/` is generated and
// gitignored, so `import/order` cannot resolve `@/paraglide/*`, classifies it as
// unknown, and ranks it BELOW the sibling import — the one place in this
// template where an `@/` alias sorts after a relative one.
//
// Moving it up to join the other aliases does not produce a warning to argue
// with. eslint-plugin-import 2.32.0's `import/order` builds its fix eagerly, at
// report time, out of two `SourceCode` methods ESLint 10 removed — so the rule
// throws instead of reporting and `eslint .` aborts at exit 2 with a TypeError,
// reporting nothing for any file. It does name this file and the rule, but it
// reads as a broken toolchain rather than an import order.
//
// WHICH method appears depends on the arrangement, so grep for both. Measured
// in an installed scaffold: moving this import up to the internal group throws
// `getTokenOrCommentBefore` (via `fixOutOfOrder`), while every blank-line
// variant — no blank line before the sibling, a blank line inside the external
// group, the import first in the file — throws `getTokenOrCommentAfter` (via
// `fixNewLineAfterImport`).
//
// The durable fix is teaching the shared resolver that `@/…` is internal; until
// that lands, this order is load-bearing.
import { m } from '@/paraglide/messages.js';

/**
 * The label is never written out as a literal here. `portfolio/rules/i18n.md` §9
 * forbids asserting on user-facing copy, and the default label is no longer a
 * hardcoded prop default — it is `home.counterLabel` resolved from the catalog,
 * so `'Count: 0'` would make `messages/en.json` a file you cannot reword without
 * reddening a unit test that is not about wording. Reading the same message the
 * component reads keeps the subject (the right key, and the count) and lets the
 * copy change freely.
 */
const defaultLabel = (): string => m['home.counterLabel']();

describe('Counter island', () => {
  it('renders the initial count', () => {
    render(Counter);

    expect(screen.getByRole('button')).toHaveTextContent(`${defaultLabel()}: 0`);
  });

  it('increments the count when clicked', async () => {
    render(Counter);
    const button = screen.getByRole('button');

    await fireEvent.click(button);

    expect(button).toHaveTextContent(`${defaultLabel()}: 1`);
  });

  it('renders a custom label prop', () => {
    render(Counter, { label: 'Score' });

    expect(screen.getByRole('button')).toHaveTextContent('Score: 0');
  });
});
