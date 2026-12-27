import type { KnipConfig } from 'knip';

/** Finds files, exports and packages that nothing here uses. A component counts as used once it has a story. */
export default {
  // Knip reads no CSS of its own: follow each `@import`.
  compilers: {
    css: (text: string) =>
      [...text.matchAll(/@import\s+['"]([^'"]+)/g)]
        .map(([, file]) => `import '${file}';`)
        .join('\n'),
  },
  exclude: ['catalogReferences'], // the catalogs are in the project's `pnpm-workspace.yaml`, which it doesn't read here
  // No file names them: Storybook's Astro add-on loads the first, and Vite the second.
  ignoreDependencies: ['@storybook/builder-vite', 'lightningcss'],
} satisfies KnipConfig;
