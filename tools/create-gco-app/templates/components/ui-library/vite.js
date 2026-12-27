/**
 * The Vite plugin every user of this library needs: it turns on `@media (--tablet)` and the other named breakpoints.
 * A plugin and not plain settings, because Storybook's Astro add-on takes only the plugins from `astro.config.ts`.
 * JavaScript, because Node doesn't run TypeScript from an installed package.
 *
 * @returns {import('vite').Plugin}
 */
export const namedBreakpoints = () => ({
  name: 'named-breakpoints',
  config: () => ({
    css: { transformer: 'lightningcss', lightningcss: { drafts: { customMedia: true } } },
  }),
});
