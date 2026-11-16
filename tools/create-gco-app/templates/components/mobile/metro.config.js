// Metro monorepo wiring for pnpm. See https://docs.expo.dev/guides/monorepos/
// The app lives at `mobile/<name>` — two levels below the workspace root.
const { getDefaultConfig } = require('expo/metro-config');
const fs = require('fs');
const path = require('path');
const { withUniwindConfig } = require('uniwind/metro');

const projectRoot = __dirname;
const monorepoRoot = path.resolve(projectRoot, '../..');

// The real root of every `@galanov-and-co/*` package in this app's
// `dependencies`, read from package.json so a first-party package added later
// is covered too. `use-local-deps` links them to a devkit checkout outside this
// monorepo; watching each root makes Metro pick up edits made there, and lets
// @expo/metro-file-map 57.0.4 and older (58.0.5 and older on SDK 58) resolve
// them at all: they refuse paths above the `../..` monorepo root. A registry
// install sits inside the monorepo, so its root is a harmless duplicate.
// `devDependencies` are tooling Metro never bundles, so they are left out.
const { dependencies = {} } = JSON.parse(
  fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'),
);
const firstPartyRoots = Object.keys(dependencies)
  .filter((name) => name.startsWith('@galanov-and-co/'))
  .map((name) => {
    // The same two stores the resolver reads below: pnpm's dedupeDirectDeps
    // and nodeLinker: hoisted can leave a direct dependency only at the root.
    const installed = [projectRoot, monorepoRoot]
      .map((dir) => path.join(dir, 'node_modules', name))
      .find((candidate) => fs.existsSync(candidate));
    if (!installed) {
      throw new Error(
        `metro.config.js: ${name} is in dependencies but not installed; run pnpm install`,
      );
    }
    return fs.realpathSync(installed);
  });

const config = getDefaultConfig(projectRoot);

// 1. Watch all files within the monorepo, and every first-party package's real root.
config.watchFolders = [monorepoRoot, ...firstPartyRoots];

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
