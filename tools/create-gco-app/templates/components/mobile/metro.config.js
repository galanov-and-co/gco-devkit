// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const fs = require('fs');
const path = require('path');
const { withUniwindConfig } = require('uniwind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

// Every `@galanov-and-co/*` package in this app's `dependencies`, by an entry
// point it exports: the bundle imports each one. `use-local-deps` installs
// them as `link:`s whose real target is the devkit checkout, outside the
// generated monorepo. Metro requires symlink targets to be visible through
// `watchFolders`; otherwise a package resolves in Node/TypeScript and fails
// only at bundle time ("Unable to resolve module"). For a normal registry
// install each resolves inside the monorepo's pnpm store and is a harmless
// duplicate root. A first-party runtime dependency added to `package.json`
// is added here too.
const FIRST_PARTY_RUNTIME_ENTRIES = [
  '@galanov-and-co/i18n',
  '@galanov-and-co/openapi-toolkit/client',
];

/** The directory holding the `package.json` of the package `entry` resolves into. */
function packageRoot(entry) {
  let dir = path.dirname(require.resolve(entry));
  while (!fs.existsSync(path.join(dir, 'package.json'))) dir = path.dirname(dir);
  return dir;
}

const config = getDefaultConfig(projectRoot);

// 1. Watch all files within the monorepo, and every first-party package's real root.
config.watchFolders = [monorepoRoot, ...FIRST_PARTY_RUNTIME_ENTRIES.map(packageRoot)];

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
