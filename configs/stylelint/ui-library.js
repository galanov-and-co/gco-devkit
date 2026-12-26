/** Stylelint configuration for a UI library: components take every value from tokens and set no space around them. */
import { fileURLToPath } from 'node:url';

import { shared } from './shared.js';

// The negative margin lets a touch target stick out of what is drawn.
const MARGIN =
  '(?:0|auto|calc\\((?:-1 \\* var\\(--space-[\\w-]+\\)|var\\(--space-[\\w-]+\\) \\* -1)\\))';

/** @param {{ tokens: string }} options */
export default function uiLibrary({ tokens }) {
  const config = shared(tokens);
  return {
    ...config,
    // Open source styles come in only here, so pages need no such rule.
    plugins: [...config.plugins, fileURLToPath(new URL('vendor-import-layer.js', import.meta.url))],
    rules: {
      ...config.rules,
      'gco-ui/vendor-import-layer': true,
      'declaration-property-value-allowed-list': [
        { '/^margin/': [`/^${MARGIN}(?:\\s+${MARGIN})*$/`] },
        {
          message: 'Use gap or padding inside, and let the page set the space around a component.',
        },
      ],
    },
  };
}
