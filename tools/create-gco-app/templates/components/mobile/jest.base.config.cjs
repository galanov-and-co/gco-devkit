const path = require('node:path');

/**
 * Shared jest-expo base, kept thin: it leans on the jest-expo preset.
 * `jest.unit.config.js` and `jest.integration.config.js` extend this; the
 * filename convention (`*.unit.test.tsx` / `*.integration.test.ts`) drives
 * discovery, matching the devkit's other component types.
 * @type {import('jest').Config}
 */
module.exports = {
  preset: 'jest-expo',
  clearMocks: true,
  // react-aria >=3.53.0 runs a test-only `Reflect.has(window.screen, …)` at
  // import, which throws under the react-native jest env (no `window.screen`).
  // Tests see `window.screen` as `{}`; on a device it is undefined, so app
  // code must not read it. Retire once upstream guards `window.screen` in
  // packages/react-aria/src/utils/keyboard.tsx.
  globals: { screen: {} },
  // Jest's fake timers also fake `Intl` (so `DateTimeFormat` reads the fake
  // clock), with a copy of the `Intl` the test environment started with: the
  // engine's own. That drops the app's FormatJS polyfill for the rest of the
  // file, and locale data loaded meanwhile parks in a global FormatJS buffer
  // for the next polyfill install to take. `expo-router/testing-library`'s
  // `renderRouter` turns fake timers on, so `Intl` stays real. A test that
  // passes its own `doNotFake` replaces this list, so it names `Intl` too.
  fakeTimers: { doNotFake: ['Intl'] },
  // CI runs jest on a cold transform cache, on shared runners. A test whose
  // first step renders the app transforms what it reaches inside the test: the
  // router, the providers, and the catalog and Intl data a language loads. On
  // an idle machine at Expo SDK 58 that first render takes about 5 s (2.6 s on
  // SDK 57), because react-native-reanimated 4.7's mock loads its native
  // initializers and the Sentry SDK resolves to an ESM build that is
  // transformed. Under load it took 4 to 20 s locally on both SDKs, and CI ran
  // one such file in 184 s. jest's 5 s default fails these tests on load alone,
  // so each test gets 60 s. A hung test still fails, at 60 s.
  testTimeout: 60_000,
  // `@/*` path alias — mirrors tsconfig `paths` so tests import the same way
  // source does.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    // `src/app/_layout.tsx` imports the Uniwind token entry (`global.css`),
    // which only Metro compiles; a test that renders the layout gets a stub.
    '\\.css$': '<rootDir>/tests/setup/css-stub.ts',
  },
  // MSW's `outvariant` and this app's `tools/*.mjs` are `.mjs` ESM; jest-expo's
  // preset transform only matches `.[jt]sx?`. Add an `.mjs → babel-jest`
  // transform (merges with the preset's) so those files parse. babel-jest is
  // resolved from jest-expo's directory, as jest-expo resolves its own: the
  // `@react-native/jest-preset` installs a babel-jest 29 beside Jest 30's, and a
  // bare name would take whichever one hoisting puts first.
  transform: {
    '^.+\\.mjs$': require.resolve('babel-jest', {
      paths: [path.dirname(require.resolve('jest-expo/package.json'))],
    }),
  },
  // Jest transforms only the packages this list names, so an installed package that
  // ships ESM must be on it, or a test that imports it fails with "Must use import to
  // load ES Module". The `.pnpm` entry names no package: a file in pnpm's store sits
  // under two `node_modules` directories, and the entry lets the outer one through, so
  // the package's own name decides at the inner one.
  // It is jest-expo's default list plus the published ESM i18n runtime, the openapi-toolkit
  // client (shipped as TypeScript source, imported by every generated client), MSW + its ESM
  // tree, Uniwind, and gluestack-ui's ESM tree (@gluestack-ui,
  // @legendapp/motion, react-aria/react-stately + their @react-* scopes,
  // tailwind-variants) so they get transformed rather than required raw. It
  // also covers the rest of the Sentry SDK (`@sentry/core` and its siblings, and
  // `@sentry-internal`): their `react-native` export condition, which jest-expo
  // resolves with, points at an ESM build. And it covers css-select, css-what and their
  // dependencies, which `react-native-svg/css` imports.
  // react-native-svg/-worklets and @expo/html-elements are already covered by
  // the `react-native`/`@expo` prefixes above.
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|@galanov-and-co/i18n|@galanov-and-co/openapi-toolkit|@formatjs|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|uniwind|@gluestack-ui|@legendapp|react-aria|react-stately|@react-aria|@react-stately|@react-types|tailwind-variants|@sentry|msw|@msw|@mswjs|@open-draft|cookie|until-async|rettime|is-node-process|headers-polyfill|outvariant|css-select|css-what|boolbase|dom-serializer|domelementtype|domhandler|domutils|entities|nth-check))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
};
