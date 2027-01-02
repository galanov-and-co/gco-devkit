import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import semver from 'semver';
import { POSTGRES_MIGRATE_NEEDED } from '../scaffold/project-files/workspace.js';
import { firstPartyPinRefusal } from './catalog-shape.js';
import { NEEDED_FLOORS } from './needed-floors.js';

/**
 * The first-party floors the templates depend on. A scaffold resolves `catalog:` from the published registry, never
 * from this checkout, so a template that uses a release's feature needs a floor at that release: below it, a fresh
 * scaffold can install a tool that refuses the template's own command.
 */
const REQUIRED: readonly { name: string; floor: string; because: string; source: string }[] = [
  {
    name: '@galanov-and-co/config-eslint',
    floor: '4.1.1',
    because: "the UI library's lint settings are in `@galanov-and-co/config-eslint/ui`, which installs from 4.1.1",
    source: 'configs/eslint/package.json',
  },
  {
    name: '@galanov-and-co/config-stylelint',
    floor: '1.2.1',
    because: "the UI library's rules are in `@galanov-and-co/config-stylelint/ui-library`, which installs from 1.2.1",
    source: 'configs/stylelint/package.json',
  },
  {
    name: '@galanov-and-co/ui-checks',
    floor: '0.2.0',
    because: "the UI library's Storybook preview imports `@galanov-and-co/ui-checks/storybook`, from 0.2.0",
    source: 'packages/ui-checks/package.json',
  },
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '4.2.0',
    because: '`gco-i18n sync` writes `src/i18n/catalog.ts` from 4.2.0, the module the Worker imports `catalogFor` from',
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '4.5.0',
    because: "it carries `@galanov-and-co/i18n` ^3.2.0 from 4.5.0, so sync keeps a Worker's date data to the kept sets",
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '3.4.0',
    because: 'its i18n rule recognises `@galanov-and-co/i18n-cli`, the only name the templates declare',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '3.2.0',
    because: '`catalogFor` reads `refuseUnkeptDates` from 3.2.0, which `makeTestEnv` and the SSR `serverT` set',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '3.4.0',
    because:
      'the mobile font-coverage test imports `readCmap` and `uncoveredCharacters` from `@galanov-and-co/i18n/build`, both from 3.4.0',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '3.4.1',
    because:
      'it was the first release tested on `@formatjs/intl-datetimeformat` 7.8.1, the version this catalog ' +
      'pinned when the floor was set, and its matcher reads an alias that carries a region',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '3.6.1',
    because:
      "the UI library's language picker imports `initLanguagePicker` from " +
      '`@galanov-and-co/i18n/picker`, from 3.6.0, and the picker clears its search when it closes from 3.6.1',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '4.0.0',
    because:
      'it is the first release whose `@formatjs/*` peers admit the majors this catalog pins (intl-datetimeformat 8, ' +
      'intl-listformat 9, intl-numberformat 10, intl-pluralrules 7, intl-relativetimeformat 13); every 3.x release ' +
      'peers the majors before them, which a project under `strictPeerDependencies` refuses',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '4.1.0',
    because:
      "the website's `src/i18n/offer.ts` imports `offerTag` and `OfferOptions`, and the UI library's language offer " +
      'imports `OFFER_DISMISSED_COOKIE`, from `@galanov-and-co/i18n/routing`, all from 4.1.0; below it the site ' +
      'fails `tsc`',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '4.2.0',
    because:
      'it is the first release whose `@formatjs/intl-getcanonicallocales` peer admits 4.x, the major this catalog ' +
      'pins; 4.1.x peers it at `^3.0.0`, which a project under `strictPeerDependencies` refuses',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '4.4.0',
    because: "the UI library's Storybook imports `@galanov-and-co/i18n/pseudo`, from 4.4.0",
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n',
    floor: '4.4.1',
    because:
      'its language offer marks the page busy while it loads, from 4.4.1, which the visual checks the website ships ' +
      'wait for; below it a check can take its picture before the offer shows',
    source: 'packages/i18n/package.json',
  },
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '7.0.0',
    because:
      'from 7.0.0 its sync reads a `website` component, its preflight refusing a `frontend` one, and writes the ' +
      "language picker's outputs for the picker keys the template's English catalog holds: the match-table " +
      "module, one offer file per language, and each shipped language's name in the built catalogs",
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '8.0.0',
    because:
      'from 8.0.0 it localizes a worker only with `"i18n": true`, as the templates write it, and skips the ' +
      'rest, so a worker carrying no catalog gets no i18n outputs',
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/i18n-cli',
    floor: '8.2.0',
    because:
      "from 8.2.0 its sync copies a `translate: false` text, such as the template's site description, into every " +
      'language without a model; below it a changed description leaves `check` red until a paid translate run',
    source: 'tools/i18n-cli/package.json',
  },
  {
    name: '@galanov-and-co/postgres-migrate',
    floor: '3.0.0',
    because:
      "the migration image's entrypoint is `up --schemas` and the package's quality gate runs `generate --check`, " +
      'both from 3.0.0',
    source: 'tools/postgres-migrate/package.json',
  },
  {
    name: '@galanov-and-co/postgres-migrate',
    floor: '3.1.0',
    because:
      'it publishes `goose-version` from 3.1.0, the file the migration image builds goose from and the Go ' +
      "`Makefile`'s migrate targets read; below it the image build and the targets refuse",
    source: 'tools/postgres-migrate/package.json',
  },
  {
    name: '@galanov-and-co/postgres-migrate',
    floor: '3.2.0',
    because:
      "it publishes `go/` from 3.2.0, the Go migration program the migration image builds and runs under its " +
      'session lock; below it the image build refuses',
    source: 'tools/postgres-migrate/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '4.0.0',
    because:
      "its goose-version rule, from 4.0.0, fails a Go service whose go.mod goose differs from postgres-migrate's pin",
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '5.0.0',
    because:
      'from 5.0.0 it reads a `website` component, the only web component the templates write, with the ' +
      '`gco-website-*` reusables and `website-path`, and refuses a `frontend` one',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '6.0.0',
    because: "from 6.0.0 it reads a worker's `bindings`, the only form the templates write, and refuses `databases`",
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '7.0.0',
    because:
      'from 7.0.0 its `binding-parity` check holds `src/worker.generated.ts` and the `wrangler.toml` bindings region ' +
      'the templates write to the manifest, and its bundle-input and pseudo-locale wiring rules skip a worker ' +
      'without `"i18n": true`, which the templates write only on a worker that carries a catalog',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '7.1.0',
    because:
      "from 7.1.0 its `binding-parity` check reads the `durable-object` and `worker` bindings and a host's `role` and " +
      '`classes`, which the templates write for a Durable Object host and its callers, and its deploy rule passes a ' +
      'host, which declares no routes',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/gco-doctor',
    floor: '7.6.0',
    because:
      'from 7.6.0 it only warns, until the production deploy, about a site description that is written but not ' +
      'translated yet; below it the pre-push hook refuses a new website whose description has just been written',
    source: 'tools/gco-doctor/package.json',
  },
  {
    name: '@galanov-and-co/openapi-toolkit',
    floor: '2.2.0',
    because:
      'the mobile app configures its clients with `configure({ origin })`, from 2.2.0; below it the option does not ' +
      'exist. Root `openapi:codegen` and its check also regenerate later Go services and Workers from that release',
    source: 'packages/openapi-toolkit/package.json',
  },
  {
    name: '@galanov-and-co/eslint-rules',
    floor: '4.0.0',
    because:
      "a D1-bound Worker's `eslint.config.js` passes `schema-ownership` a `schemaPaths` option, from 4.0.0; below it " +
      'the rule takes `schemaPackage` in its place and refuses an option it does not declare',
    source: 'packages/eslint-rules/package.json',
  },
  {
    name: '@galanov-and-co/eslint-rules',
    floor: '4.1.0',
    because:
      "a Durable Object host's `eslint.config.js` turns on `keep-objects-asleep` for its source, from 4.1.0; below " +
      'it the plugin has no such rule and ESLint refuses the config',
    source: 'packages/eslint-rules/package.json',
  },
  {
    name: '@galanov-and-co/eslint-rules',
    floor: '4.2.0',
    because:
      "a Durable Object host's `eslint.config.js` turns on `storage-in-shell`, `no-set-alarm`, `delete-all-in-erase` " +
      'and `migrate-in-schema-helpers` for its source, from 4.2.0; below it the plugin has no such rules and ESLint ' +
      'refuses the config',
    source: 'packages/eslint-rules/package.json',
  },
  {
    name: '@galanov-and-co/eslint-rules',
    floor: '5.0.0',
    because:
      "a Worker's `eslint.config.js` passes `schema-ownership` the list of cross-module queries, from 5.0.0; below it " +
      'the rule refuses the option',
    source: 'packages/eslint-rules/package.json',
  },
  {
    name: '@galanov-and-co/eslint-rules',
    floor: '5.1.0',
    because:
      "a website's `eslint.config.js` passes `module-boundary` the `directComponents` option, from 5.1.0; below it the " +
      'rule refuses the option and ESLint the config',
    source: 'packages/eslint-rules/package.json',
  },
  {
    name: '@galanov-and-co/d1-migrate',
    floor: '2.1.0',
    because:
      "a D1 database's `db:generate` runs `d1-migrate generate`, which from 2.1.0 checks the migration drizzle-kit " +
      'writes with the rebuild guard and refuses one whose table rebuild would damage rows; below it nothing checks it',
    source: 'tools/d1-migrate/package.json',
  },
  {
    name: '@galanov-and-co/do-scheduler',
    floor: '2.0.0',
    because:
      "a Durable Object host's `src/object-shell.ts` calls the scheduler's `scheduleTask()`, `cancelTask()` and " +
      '`readTask()`, named so from 2.0.0; below it the host fails `tsc`',
    source: 'packages/do-scheduler/package.json',
  },
];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.resolve(HERE, '../..');
const REPO = path.resolve(TOOL, '../..');

const catalog = (
  parse(readFileSync(path.join(TOOL, 'dependencies/pnpm/pnpm-workspace.yaml'), 'utf8')) as {
    catalog: Record<string, string>;
  }
).catalog;

/**
 * Why a catalog line fails, or `undefined` when it holds. The line is one exact release (a caret, a tilde or a union
 * is refused), at or below the workspace's version of the package, any major, since Renovate moves the pin only after
 * a release publishes, and at or above the floor the templates need.
 */
function refusal(spec: string | undefined, floor: string, version: string): string | undefined {
  return firstPartyPinRefusal(spec, version) ?? (semver.lt(spec!, floor) ? `${spec!} is below ${floor}` : undefined);
}

describe('first-party catalog floors', () => {
  it.each(REQUIRED)('$name is at or above $floor: $because', ({ name, floor, source }) => {
    const { name: sourceName, version } = JSON.parse(readFileSync(path.join(REPO, source), 'utf8')) as {
      name: string;
      version: string;
    };
    expect(sourceName, source).toBe(name);
    expect(refusal(catalog[name], floor, version), `${name} ${catalog[name]} against ${source}`).toBeUndefined();
  });

  // `add` raises a project's postgres-migrate only below this release, so it must be the highest floor above.
  it('holds the release add raises postgres-migrate to at the highest postgres-migrate floor', () => {
    const floors = REQUIRED.filter(({ name }) => name === '@galanov-and-co/postgres-migrate').map(({ floor }) => floor);
    expect(semver.rsort(floors)[0]).toBe(POSTGRES_MIGRATE_NEEDED);
  });

  // `add` raises a first-party entry below its needed floor and refuses one a release line below it, so each constant
  // is that package's highest floor above, and every package with a floor has a constant.
  it.each([...new Set(REQUIRED.map(({ name }) => name))])('holds the floor add needs of %s at its highest row', (name) => {
    const floors = REQUIRED.filter((row) => row.name === name).map(({ floor }) => floor);
    expect(NEEDED_FLOORS[name]).toBe(semver.rsort(floors)[0]);
  });

  it('names no needed floor for a package without a row', () => {
    const named = new Set(REQUIRED.map(({ name }) => name));
    expect(Object.keys(NEEDED_FLOORS).filter((name) => !named.has(name))).toEqual([]);
  });

  it.each([
    ['4.3.0', '4.3.0', 'equal to the checkout'],
    ['4.3.0', '4.3.1', 'a patch below the checkout'],
    ['4.3.0', '5.0.0', 'a major below the checkout'],
    ['4.2.0', '4.2.0', 'at the floor'],
  ])('holds %j over a floor of 4.2.0 at a checkout of %s: %s', (spec, version) => {
    expect(refusal(spec, '4.2.0', version)).toBeUndefined();
  });

  it.each<[string | undefined, string, string]>([
    ['4.4.0', '4.3.0', "4.4.0 is above the workspace's 4.3.0"],
    ['5.0.0', '4.3.0', "5.0.0 is above the workspace's 4.3.0"],
    ['4.1.0', '5.0.0', '4.1.0 is below 4.2.0'],
    ['^4.3.0', '5.0.0', '"^4.3.0" is not an exact version'],
    ['~4.3.0', '5.0.0', '"~4.3.0" is not an exact version'],
    ['5.0.0 || 4.3.0', '5.0.0', '"5.0.0 || 4.3.0" is not an exact version'],
    ['^5.0.0 || ^4.3.0', '5.0.0', '"^5.0.0 || ^4.3.0" is not an exact version'],
    ['5.0.0-rc.1', '5.0.0', '"5.0.0-rc.1" is not an exact version'],
    ['*', '5.0.0', '"*" is not an exact version'],
    ['', '5.0.0', '"" is not an exact version'],
    [undefined, '5.0.0', '"" is not an exact version'],
  ])('refuses %j over a floor of 4.2.0 at a checkout of %s: %s', (spec, version, why) => {
    expect(refusal(spec, '4.2.0', version)).toBe(why);
  });
});
