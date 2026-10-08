// The package's own version, for what tells a vendor which client is calling. release-please rewrites the marked line
// at each release (`extra-files` in `.github/release-please-config.json`); `tests/unit/version.unit.test.ts` holds it
// to `package.json`.

/** The version `package.json` holds. */
export const VERSION = '0.2.1'; // x-release-please-version
