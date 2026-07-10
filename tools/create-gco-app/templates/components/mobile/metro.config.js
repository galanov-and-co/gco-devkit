// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');
const { withUniwindConfig } = require('uniwind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// 1. Watch all files within the monorepo.
config.watchFolders = [monorepoRoot];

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
module.exports = withUniwindConfig(config, {
  cssEntryFile: './src/global.css',
  dtsFile: './src/uniwind-types.d.ts',
});
