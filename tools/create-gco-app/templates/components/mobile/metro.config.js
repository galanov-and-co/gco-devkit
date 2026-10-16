// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const { withUniwindConfig } = require('uniwind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');
// `use-local-deps` installs this package as a `link:` whose real target is the
// devkit checkout, outside the generated monorepo. Metro requires symlink
// targets to be visible through `watchFolders`; otherwise the package root can
// resolve in Node/TypeScript while its exported React Native polyfill fails
// only at bundle time. For a normal registry install this resolves inside the
// monorepo's pnpm store and is a harmless duplicate root.
const i18nPackageRoot = path.resolve(require.resolve('@galanov-and-co/i18n'), '../..');

const config = getDefaultConfig(projectRoot);

// 1. Watch all files within the monorepo.
config.watchFolders = [monorepoRoot, i18nPackageRoot];

// 2. Resolve packages from the app's own store AND the workspace root store
//    (pnpm hoists shared deps to the root `node_modules`).
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(monorepoRoot, 'node_modules'),
];

// 3. Uniwind is the styling engine — a build-time Metro plugin (no Babel step).
//    It reads the Tailwind token config from `cssEntryFile` and auto-generates
//    className typings at `dtsFile`. Must be the OUTERMOST wrapper, applied
//    after the monorepo resolver settings above are in place.
//    An `extraThemes` entry here goes in `EXTRA_THEMES` in
//    `tests/line-height-floor.unit.test.ts` too.
module.exports = withUniwindConfig(config, {
  cssEntryFile: './src/global.css',
  dtsFile: './src/uniwind-types.d.ts',
});
