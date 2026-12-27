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
  // No file here names them: another package loads them.
  ignoreDependencies: [
    // Storybook's Astro add-on
    '@storybook/builder-vite',
    // Vite
    'lightningcss',
    // `@galanov-and-co/config-eslint/ui`
    '@eslint-community/eslint-plugin-eslint-comments',
    'eslint-plugin-astro',
    'eslint-plugin-jsx-a11y',
    'eslint-plugin-svelte',
  ],
} satisfies KnipConfig;
