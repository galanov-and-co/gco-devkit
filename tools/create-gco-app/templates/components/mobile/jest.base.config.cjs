/**
 * Shared jest-expo base (design principle 5 — thin, leans on the preset).
 * `jest.unit.config.js` and `jest.integration.config.js` extend this; the
 * filename convention (`*.unit.test.tsx` / `*.integration.test.ts`) drives
 * discovery, matching the devkit's other component types.
 * @type {import('jest').Config}
 */
module.exports = {
  preset: 'jest-expo',
  clearMocks: true,
  // `@/*` path alias — mirrors tsconfig `paths` so tests import the same way
  // source does.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  // MSW (`msw/native`) and its interceptor deps ship `.mjs` ESM; jest-expo's
  // preset transform only matches `.[jt]sx?`. Add an `.mjs → babel-jest`
  // transform (merges with the preset's) so those files parse.
  transform: {
    '^.+\\.mjs$': 'babel-jest',
  },
  // Reproduces jest-expo's default transformIgnorePatterns (the `.pnpm` entry is
  // what makes pnpm's nested store work) and EXTENDS the whitelist with MSW +
  // its ESM dependency tree (and Uniwind, which ships ESM) so they get
  // transformed rather than required raw.
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|uniwind|msw|@mswjs|@bundled-es-modules|@open-draft|until-async|rettime|is-node-process|headers-polyfill|strict-event-emitter|outvariant|graphql))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
};
