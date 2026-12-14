// The package's own version, for what tells the Codex app-server which client is calling (`clientInfo.version`).
// release-please rewrites the marked line at each release (`extra-files` in `.github/release-please-config.json`);
// `tests/unit/release-please.unit.test.ts` holds it to `package.json`.

/** The version `package.json` holds. */
export const VERSION = '1.1.2'; // x-release-please-version
