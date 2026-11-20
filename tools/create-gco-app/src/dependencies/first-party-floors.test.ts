import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The first-party floors the templates depend on. A scaffold resolves `catalog:` from the published registry, never
 * from this checkout, so a template that uses a release's feature needs a floor at that release: below it, a fresh
 * scaffold can install a tool that refuses the template's own command.
 */
const REQUIRED: readonly { name: string; floor: string; because: string; source: string }[] = [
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
    because: 'its i18n rule recognises `@galanov-and-co/i18n-cli`, the only name the templates declare (PD-121)',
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
      "the website's `src/scripts/language-picker.ts` imports `initLanguagePicker` from " +
      '`@galanov-and-co/i18n/picker`, from 3.6.0, and the picker clears its search when it closes from 3.6.1',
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
    name: '@galanov-and-co/openapi-toolkit',
    floor: '2.2.0',
    because:
      'the mobile app configures its clients with `configure({ origin })`, from 2.2.0; below it the option does not ' +
      'exist. Root `openapi:codegen` and its check also regenerate later Go services and Workers from that release',
    source: 'packages/openapi-toolkit/package.json',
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

function parts(version: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) throw new Error(`not a plain version: ${version}`);
  return match.slice(1).map(Number);
}

function compare(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/**
 * Why a catalog line fails, or `undefined` when it holds. A line is one caret range or a union of them, which the
 * release branch of a major needs: this checkout is at the new major there, while the registry a scaffold installs
 * from still holds only the old one. Each member is held as a lone range is.
 */
function refusal(spec: string | undefined, floor: string, version: string): string | undefined {
  for (const member of (spec ?? '').split('||').map((part) => part.trim())) {
    const start = /^\^(\d+\.\d+\.\d+)$/.exec(member)?.[1];
    if (start === undefined) return `${JSON.stringify(member)} is not a caret range`;
    if (compare(start, floor) < 0) return `${member} admits releases below ${floor}`;
    // A range that starts above this checkout's version names a release that does not exist yet.
    if (compare(start, version) > 0) return `${member} starts above the checkout's ${version}`;
  }
  return undefined;
}

describe('first-party catalog floors', () => {
  it.each(REQUIRED)('$name is at or above $floor: $because', ({ name, floor, source }) => {
    const { version } = JSON.parse(readFileSync(path.join(REPO, source), 'utf8')) as { version: string };
    expect(refusal(catalog[name], floor, version), `${name} ${catalog[name]} against ${source}`).toBeUndefined();
  });

  it.each([
    ['^4.3.0', '4.3.0'],
    ['^5.0.0', '5.0.0'],
    ['^5.0.0 || ^4.3.0', '5.0.0'],
    ['^4.2.0 || ^4.10.0 || ^5.0.0', '5.0.0'],
  ])('holds %j over a floor of 4.2.0 at a checkout of %s', (spec, version) => {
    expect(refusal(spec, '4.2.0', version)).toBeUndefined();
  });

  it.each<[string | undefined, string, string]>([
    ['^5.0.0 || ^4.3.0', '4.3.0', "^5.0.0 starts above the checkout's 4.3.0"],
    ['^5.0.0 || ^4.1.0', '5.0.0', '^4.1.0 admits releases below 4.2.0'],
    ['^5.0.0 || ~4.3.0', '5.0.0', '"~4.3.0" is not a caret range'],
    ['^5.0.0 || 4.3.0', '5.0.0', '"4.3.0" is not a caret range'],
    ['^5.0.0 || *', '5.0.0', '"*" is not a caret range'],
    ['^5.0.0-rc.1 || ^4.3.0', '5.0.0', '"^5.0.0-rc.1" is not a caret range'],
    ['^5.0.0 ||', '5.0.0', '"" is not a caret range'],
    ['|| ^4.3.0', '5.0.0', '"" is not a caret range'],
    ['', '5.0.0', '"" is not a caret range'],
    [undefined, '5.0.0', '"" is not a caret range'],
  ])('refuses %j over a floor of 4.2.0 at a checkout of %s: %s', (spec, version, why) => {
    expect(refusal(spec, '4.2.0', version)).toBe(why);
  });
});
