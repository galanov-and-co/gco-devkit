/**
 * The FormatJS `locale-data` files this package carries for languages the pinned FormatJS majors no longer ship
 * (decision 78): `vendor/formatjs-data/<package without its scope>/<code>.js`, each a held release's file byte for
 * byte (`vendor/formatjs-data/SOURCE`). Every reader looks here only after the install's own chain has no file:
 * `readPayload`, `mobileDataFile`, and through them `gco-i18n sync` and its preflight.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The subpath the package exports the carried files under: `@galanov-and-co/i18n/formatjs-data/<package>/<code>.js`. */
export const CARRIED_EXPORT = '@galanov-and-co/i18n/formatjs-data';

/** `@formatjs/intl-numberformat` → `intl-numberformat`: the carried directory a package's files sit in. */
const unscoped = (pkg: string): string => pkg.slice(pkg.indexOf('/') + 1);

/**
 * Resolved on first use, not at import: a consumer whose tests import `./build` under Jest sees `import.meta.url` as
 * null. `src/build/` and `dist/build/` both sit two levels below the package root.
 */
let carriedDir: string | undefined;
const dir = (): string => (carriedDir ??= fileURLToPath(new URL('../../vendor/formatjs-data/', import.meta.url)));

/** The carried file of `pkg` for exactly `code`, as an absolute path, or `undefined` when none is carried. */
export function carriedDataFile(pkg: string, code: string): string | undefined {
  const file = `${dir()}${unscoped(pkg)}/${code}.js`;
  return existsSync(file) ? file : undefined;
}

/** The module id a React Native app requires `pkg`'s carried file for `code` by, through the package's exports. */
export const carriedDataId = (pkg: string, code: string): string => `${CARRIED_EXPORT}/${unscoped(pkg)}/${code}.js`;
