// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const fs = require('fs');
const path = require('path');
const { withUniwindConfig } = require('uniwind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

// Every `@galanov-and-co/*` package in this app's `dependencies`, by an entry
// point it exports. `use-local-deps` links them to a devkit checkout outside
// this monorepo; watching each one's real root makes Metro pick up edits made
// there, and lets @expo/metro-file-map <= 57.0.4 resolve them at all (it
// refuses paths above the `../..` monorepo root). A registry install sits
// inside the monorepo, so the extra root is harmless. Add a new first-party
// runtime dependency here too.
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
