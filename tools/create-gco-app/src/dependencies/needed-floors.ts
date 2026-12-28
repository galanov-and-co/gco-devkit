/**
 * The release of each first-party package that the files `add` writes need: `add` raises a project's catalog entry
 * that admits anything below it, within its release line, and refuses one that admits no release of that line or a
 * later one. Each value is that package's highest `REQUIRED` row in `first-party-floors.test.ts`, which holds them
 * equal, so a floor-row PR that raises a row raises its constant with it. A first-party package with no row has no
 * constant: `add` holds it to the scaffold pin's release line alone.
 */
export const NEEDED_FLOORS: Readonly<Record<string, string>> = {
  '@galanov-and-co/config-eslint': '4.1.1',
  '@galanov-and-co/config-stylelint': '1.2.1',
  '@galanov-and-co/d1-migrate': '2.1.0',
  '@galanov-and-co/do-scheduler': '2.0.0',
  '@galanov-and-co/eslint-rules': '5.1.0',
  '@galanov-and-co/gco-doctor': '7.6.0',
  '@galanov-and-co/i18n': '4.4.1',
  '@galanov-and-co/i18n-cli': '8.2.0',
  '@galanov-and-co/openapi-toolkit': '2.2.0',
  '@galanov-and-co/postgres-migrate': '3.2.0',
  '@galanov-and-co/ui-checks': '0.2.0',
};
