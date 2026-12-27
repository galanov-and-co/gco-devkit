import svelte from '@astrojs/svelte';
import { defineConfig } from 'astro/config';

import { namedBreakpoints } from './vite.js';

/** Only for Storybook, which compiles the components the way a website does. */
export default defineConfig({
  integrations: [svelte()],
  vite: { plugins: [namedBreakpoints()] },
});
