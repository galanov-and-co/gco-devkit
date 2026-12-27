import type { KnipConfig } from 'knip';

/** Finds files, exports and packages that nothing here uses. */
export default {
  // Named only in a string or by a tool, so knip can't follow them.
  entry: ['.lighthouserc.cjs', 'tests/{build,helpers}/*{.global-setup,-stub}.ts'],
  project: ['{scripts,src,tests}/**/*.{astro,css,svelte,ts}'],
  // Knip reads no CSS of its own: follow each `@import`.
  compilers: {
    css: (text: string) =>
      [...text.matchAll(/@import\s+['"]([^'"]+)/g)]
        .map(([, file]) => `import '${file}';`)
        .join('\n'),
  },
  exclude: ['catalogReferences'], // the catalogs are in the project's `pnpm-workspace.yaml`, which it doesn't read here
  ignoreExportsUsedInFile: true,
  // Written by `pnpm openapi:codegen`, whether a page uses it yet or not.
  ignore: ['src/generated/**'],
  // The files of the mode this website isn't in, and what `gco-i18n sync` writes.
  ignoreFiles: ['src/config/{modes,templates}/*.ts', 'src/i18n/{catalog,server-t/*}.ts'],
  // No file here names them: another package loads them.
  ignoreDependencies: [
    // `lhci`
    'lighthouse',
    // the project's browserslist
    'browserslist-config-baseline',
    // `@galanov-and-co/config-eslint/ui`
    '@eslint-community/eslint-plugin-eslint-comments',
    'eslint-plugin-astro',
    'eslint-plugin-jsx-a11y',
    'eslint-plugin-svelte',
  ],
} satisfies KnipConfig;
