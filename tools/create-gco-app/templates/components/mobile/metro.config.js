// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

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

module.exports = config;
