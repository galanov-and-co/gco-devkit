import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_OVERRIDES,
  getDependencySources,
  overridesFor,
} from './sources.js';
import { firstPartyPinRefusal, isExactVersion } from './catalog-shape.js';
import { renderTemplate } from '../engine/template.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');
const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('dependency sources', () => {
  it('loads pnpm catalog versions as the exact pins they are', async () => {
    const sources = await getDependencySources();

    for (const name of ['typescript', '@eslint/js']) {
      const pin = sources.catalogVersion(name);
      expect(isExactVersion(pin), `the catalog's ${name} ${pin}`).toBe(true);
    }
  });

  it('pins eslint-rules exactly, at or below its workspace version', async () => {
    const sources = await getDependencySources();
    const { version } = JSON.parse(
      await readFile(path.join(REPO_ROOT, 'packages/eslint-rules/package.json'), 'utf-8'),
    ) as { version: string };

    expect(
      firstPartyPinRefusal(sources.catalogVersion('@galanov-and-co/eslint-rules'), version),
    ).toBeUndefined();
  });

  // Renovate moves the pin only after a release publishes, so it may trail the workspace by any release, a major's
  // included.
  it.each([
    ['3.1.0', 'equal to the checkout'],
    ['3.0.9', 'a patch below the checkout'],
    ['2.5.0', 'a major below the checkout'],
  ])('holds an eslint-rules pin of %j at a checkout of 3.1.0: %s', (pin) => {
    expect(firstPartyPinRefusal(pin, '3.1.0')).toBeUndefined();
  });

  it.each([
    ['3.1.1', "3.1.1 is above the workspace's 3.1.0"],
    ['4.0.0', "4.0.0 is above the workspace's 3.1.0"],
    ['^3.1.0', '"^3.1.0" is not an exact version'],
    ['~3.1.0', '"~3.1.0" is not an exact version'],
    ['^4.0.0 || ^3.1.0', '"^4.0.0 || ^3.1.0" is not an exact version'],
  ])('refuses an eslint-rules pin of %j at a checkout of 3.1.0: %s', (pin, why) => {
    expect(firstPartyPinRefusal(pin, '3.1.0')).toBe(why);
  });

  it('provides every React Native Intl polyfill peer from the catalog', async () => {
    const sources = await getDependencySources();

    // Which version each pin holds is the next tests' concern (the versions packages/i18n tests); this one holds
    // that every peer is there, as one exact release, so a FormatJS bump needs no edit here.
    const notExact = [
      '@formatjs/intl-getcanonicallocales',
      '@formatjs/intl-locale',
      '@formatjs/intl-pluralrules',
      '@formatjs/intl-numberformat',
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-relativetimeformat',
      '@formatjs/intl-listformat',
    ]
      .map((name) => [name, sources.catalog[name]] as const)
      .filter(([, pin]) => !isExactVersion(pin))
      .map(([name, pin]) => `${name}: ${JSON.stringify(pin ?? null)}`);
    expect(notExact).toEqual([]);
  });

  // gco-devkit#892. Each FormatJS pin must satisfy every range the shipped i18n-cli and i18n declare: a pin outside
  // them (7.7.0 against ^7.8.0) is red. This does not catch #892's own failure, a pin inside the range but below the
  // release the tool's caret resolves to (7.8.0 against a resolved 7.8.1): that needs the registry, and
  // gco-devkit#893 removes the comparison instead.
  it('pins every FormatJS package within the ranges the shipped i18n-cli and i18n declare', async () => {
    const sources = await getDependencySources();
    const declared = async (manifest: string, field: 'dependencies' | 'peerDependencies') =>
      (
        JSON.parse(await readFile(path.join(REPO_ROOT, manifest), 'utf-8')) as Record<
          string,
          Record<string, string>
        >
      )[field] ?? {};
    const ranges = [
      ['i18n-cli', await declared('tools/i18n-cli/package.json', 'dependencies')],
      ['i18n', await declared('packages/i18n/package.json', 'peerDependencies')],
    ] as const;

    const misses: string[] = [];
    for (const [name, pin] of Object.entries(sources.catalog)) {
      if (!name.startsWith('@formatjs/intl-')) continue;
      const lowest = semver.minVersion(pin)?.version ?? pin;
      for (const [owner, deps] of ranges) {
        const range = deps[name];
        if (range === undefined) continue;
        if (!semver.satisfies(lowest, range)) {
          misses.push(`${name} ${pin}: ${owner} declares ${range}`);
        }
      }
    }
    expect(misses).toEqual([]);
  });

  // Four copies name the FormatJS packages/i18n's suites ran on: its devDependencies, this catalog, the i18n README's
  // "FormatJS versions tested" and the shared Renovate preset's ties. The README must name exactly the devDependency
  // versions, and every catalog entry and tie must be that exact version, so a scaffolded app installs what was tested
  // and a product's Renovate moves it to nothing else.
  it('keeps the catalog FormatJS and the i18n README on the versions packages/i18n tests', async () => {
    const sources = await getDependencySources();
    const tested = Object.fromEntries(
      Object.entries(
        (
          JSON.parse(
            await readFile(path.join(REPO_ROOT, 'packages/i18n/package.json'), 'utf-8'),
          ) as {
            devDependencies: Record<string, string>;
          }
        ).devDependencies,
      ).filter(([name]) => name.startsWith('@formatjs/intl-')),
    );
    const readme = await readFile(path.join(REPO_ROOT, 'packages/i18n/README.md'), 'utf-8');
    const paragraph =
      /\*\*FormatJS versions tested:\*\*([\s\S]*?)\sthe\s+package's\s+devDependencies/.exec(
        readme,
      )?.[1];
    expect(paragraph).toBeDefined();
    const named = Object.fromEntries(
      [...(paragraph ?? '').matchAll(/\b(intl-[a-z]+) (\d+\.\d+\.\d+)/g)].map(
        ([, name, version]) => [`@formatjs/${name}`, version],
      ),
    );
    const catalog = Object.fromEntries(
      Object.entries(sources.catalog).filter(([name]) => name.startsWith('@formatjs/intl-')),
    );

    expect(Object.keys(tested).length).toBe(7);
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(tested).sort());
    expect(named).toEqual(tested);
    const drift: string[] = [];
    for (const [name, version] of Object.entries(tested)) {
      const pin = catalog[name] ?? '';
      if (!isExactVersion(pin) || pin !== version)
        drift.push(`${name}: catalog ${pin}, packages/i18n tests ${version}`);
    }
    expect(drift).toEqual([]);

    // The fourth copy: the shared preset ties each product's FormatJS that carries locale data at or below the tested
    // release (`allowedVersions: "<=x.y.z"`), and gco-devkit's own renovate.json moves those literals through a regex
    // manager in the `formatjs` group. Each tie must equal the devDependency, and that manager must read all five.
    const presetText = await readFile(
      path.join(REPO_ROOT, 'configs/renovate/default.json'),
      'utf-8',
    );
    const preset = JSON.parse(presetText) as {
      packageRules: { matchPackageNames?: string[]; allowedVersions?: string }[];
    };
    const ties: Record<string, string> = {};
    for (const rule of preset.packageRules) {
      const tie = /^<=(\d+\.\d+\.\d+)$/.exec(rule.allowedVersions ?? '')?.[1];
      const [name] = rule.matchPackageNames ?? [];
      if (tie !== undefined && name?.startsWith('@formatjs/intl-')) ties[name] = tie;
    }
    const localeData = [
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-listformat',
      '@formatjs/intl-numberformat',
      '@formatjs/intl-pluralrules',
      '@formatjs/intl-relativetimeformat',
    ];
    expect(ties).toEqual(Object.fromEntries(localeData.map((name) => [name, tested[name]])));

    const own = JSON.parse(await readFile(path.join(REPO_ROOT, 'renovate.json'), 'utf-8')) as {
      customManagers: { managerFilePatterns: string[]; matchStrings: string[] }[];
    };
    const manager = own.customManagers.find((m) =>
      m.managerFilePatterns.includes('/^configs/renovate/default\\.json$/'),
    );
    expect(manager).toBeDefined();
    const read: Record<string, string | undefined> = {};
    for (const source of manager?.matchStrings ?? []) {
      for (const m of presetText.matchAll(new RegExp(source, 'g'))) {
        read[m.groups?.['depName'] ?? '(no depName)'] = m.groups?.['currentValue'];
      }
    }
    expect(read).toEqual(ties);
  });

  // GHSA-2xp8-p559-r942 affects css-what from 2.0.0, GHSA-9j36-46c5-8qff and GHSA-4x64-245j-54h4
  // from 3.0.0, all below 8.1.0. GHSA-67qx-9g9r-35qr and GHSA-42h4-gpjh-8xhf, with four more,
  // affect domutils up to 4.0.2. svgo 4 and react-native-svg 15 reach both through css-select 6
  // and 5, which cannot run on domutils 4, so css-select itself moves to 7.
  it('floors css-what, css-select and domutils under svgo 4, react-native-svg 15 and htmlparser2 9', () => {
    const floors = DEPENDENCY_OVERRIDES.filter((o) => /css-what|css-select|domutils/.test(o.selector));
    expect(floors.map((o) => [o.selector, o.floor])).toEqual([
      ['svgo@4>css-what', '^8.1.0'],
      ['svgo@4>css-select', '^7.0.0'],
      ['htmlparser2@9>domutils', '^4.1.2'],
      ['react-native-svg@15>css-select', '^7.0.0'],
    ]);
    // Non-vacuity: no parent's own range admits the fix, and no floor admits an affected version.
    for (const [parentRange, floor, fixed, affected] of [
      ['^7.0.0', '^8.1.0', '8.1.0', '8.0.0'],
      ['^6.0.0', '^7.0.0', '7.0.0', '6.0.0'],
      ['^5.1.0', '^7.0.0', '7.0.0', '5.2.2'],
      ['^3.1.0', '^4.1.2', '4.1.2', '4.0.2'],
    ] as const) {
      expect(semver.satisfies(fixed, parentRange)).toBe(false);
      expect(semver.satisfies(fixed, floor)).toBe(true);
      expect(semver.satisfies(affected, floor)).toBe(false);
    }
  });

  // gco-devkit#593, gco-devkit#637, gco-devkit#1174. The undici@7 and sharp@0.35.2
  // floors existed because exact pins held undici 7 below 7.30.1 (orval's
  // @scalar/json-magic 0.15, @cloudflare/vitest-pool-workers' miniflare 4,
  // wrangler's miniflare 5) and sharp at 0.35.2 (the pool's miniflare 4). With the
  // pool replaced by @cloudflare/vitest-plugin, a fresh, gated, override-free
  // scaffold with every component type and a D1 database resolves undici 7 at
  // 7.30.1 and above and sharp at 0.35.5 only, so both retired by their own
  // conditions. Neither may come back unmeasured.
  it('carries no undici or sharp floor', () => {
    expect(
      DEPENDENCY_OVERRIDES.map((o) => o.selector).filter((s) => /^(undici|sharp)\b/.test(s)),
    ).toEqual([]);
  });

  // GHSA-3g3m-2fjr-6pw4 affects glob 9.0.0 up to 14.0.2. Expo SDK 58's Jest 30
  // and Sentry parents declare glob ^13 (test-exclude 7: ^10). Each parent is
  // named by major, because without the `babel-plugin-istanbul@6>test-exclude`
  // floor the tree would also hold test-exclude 6, which calls glob 7's default
  // export, which 15 lacks. GHSA-ph72-6qx5-m2gq affects glob 10.4.0 below 15.0.5,
  // so no glob 14 is clear of it.
  // GHSA-c6wh-w8c3-cv3g affects every glob below 14.0.6, glob 7 included. A mobile app's
  // @react-native/jest-preset brings babel-jest 29 > babel-plugin-istanbul 6.1.1, and every
  // babel-plugin-istanbul up to 7.0.1 declares test-exclude ^6.0.0, whose glob ^7.1.4 has no fix.
  it('moves the test-exclude of babel-plugin-istanbul 6 to 7.0.2, under the glob and minimatch floors (GHSA-c6wh-w8c3-cv3g)', () => {
    const testExclude = DEPENDENCY_OVERRIDES.filter((o) => o.selector.endsWith('>test-exclude'));
    expect(testExclude.map((o) => [o.selector, o.floor])).toEqual([
      ['babel-plugin-istanbul@6>test-exclude', '^7.0.2'],
    ]);
    const floor = testExclude[0]?.floor ?? '';
    expect(semver.satisfies('6.0.0', floor)).toBe(false);
    expect(semver.satisfies('7.0.2', floor)).toBe(true);
    expect(semver.satisfies('8.0.0', floor)).toBe(false);
    // The moved test-exclude falls under the keys that floor its glob and minimatch.
    for (const child of ['glob', 'minimatch']) {
      const range = /^test-exclude@([^>]+)>/.exec(
        DEPENDENCY_OVERRIDES.find(
          (o) => o.selector.startsWith('test-exclude@') && o.selector.endsWith(`>${child}`),
        )?.selector ?? '',
      )?.[1];
      expect(range).toBeDefined();
      expect(
        semver.minVersion(floor) && semver.satisfies(semver.minVersion(floor)!, range ?? ''),
      ).toBe(true);
    }
  });

  it('floors glob at the first release clear of GHSA-ph72-6qx5-m2gq and the earlier two under the mobile parents only', () => {
    const glob = DEPENDENCY_OVERRIDES.filter((o) => o.selector.endsWith('>glob'));
    expect(glob.map((o) => [o.selector, o.floor])).toEqual([
      ['@jest/reporters@30>glob', '^15.0.5'],
      ['jest-config@30>glob', '^15.0.5'],
      ['jest-runtime@30>glob', '^15.0.5'],
      ['@sentry/bundler-plugins@10>glob', '^15.0.5'],
      ['test-exclude@7>glob', '^15.0.5'],
    ]);
    for (const { floor } of glob) {
      for (const affected of ['7.2.3', '10.5.0', '13.0.7', '14.0.5', '14.0.9', '15.0.4']) {
        expect(semver.satisfies(affected, floor)).toBe(false);
      }
      expect(semver.satisfies('15.0.5', floor)).toBe(true);
    }
    // Non-vacuity of the parent range, read from the selector itself: the
    // test-exclude 7 the advisory reaches is in, and test-exclude 6, whose glob 7
    // takes no import of glob 15, stays out (its own floor moves it to 7).
    const testExcludeRange = /^test-exclude@([^>]+)>glob$/.exec(
      glob.find((o) => o.selector.startsWith('test-exclude@'))?.selector ?? '',
    )?.[1];
    expect(testExcludeRange).toBeDefined();
    expect(semver.satisfies('7.0.2', testExcludeRange ?? '')).toBe(true);
    expect(semver.satisfies('6.0.0', testExcludeRange ?? '')).toBe(false);
  });

  // gco-devkit#1172. GHSA-g3hv-75wg-m249 affects every minimatch below 11.0.1,
  // GHSA-cf2h-pxjq-68xw, GHSA-hqmv-qgp3-jx75 and GHSA-c859-jr93-m5j4 every
  // 11.x below 11.0.8, and GHSA-3924-r96c-gp9w 11.0.6 below 11.0.10; the parents'
  // ranges admit 10 at most. The parents are named, and
  // eslint and config-array by major, because two consumers cannot take 11:
  // eslint-plugin-import-x 4.17.1 imports `makeRe`, which 11 removed, and a
  // mobile app's eslint 9 → config-array 0.21 calls minimatch 3's default export,
  // as would the test-exclude 6 that babel-plugin-istanbul 6 resolves without the
  // `babel-plugin-istanbul@6>test-exclude` floor.
  it('floors minimatch at 11.0.10 under the ESLint, Expo and test-exclude 7 parents only', () => {
    const minimatch = DEPENDENCY_OVERRIDES.filter((o) => o.selector.endsWith('>minimatch'));
    expect(minimatch.map((o) => [o.selector, o.floor])).toEqual([
      ['eslint@10>minimatch', '^11.0.10'],
      ['@eslint/config-array@0.23>minimatch', '^11.0.10'],
      ['@typescript-eslint/typescript-estree>minimatch', '^11.0.10'],
      ['@expo/fingerprint>minimatch', '^11.0.10'],
      ['test-exclude@7>minimatch', '^11.0.10'],
    ]);
    for (const { floor } of minimatch) {
      expect(semver.satisfies('10.2.6', floor)).toBe(false);
      expect(semver.satisfies('11.0.9', floor)).toBe(false);
      expect(semver.satisfies('11.0.10', floor)).toBe(true);
    }
    // Non-vacuity of the parent ranges: the mobile app's eslint 9 line stays out.
    expect(semver.satisfies('10.14.0', '10')).toBe(true);
    expect(semver.satisfies('9.39.5', '10')).toBe(false);
    expect(semver.satisfies('0.23.5', '0.23')).toBe(true);
    expect(semver.satisfies('0.21.2', '0.23')).toBe(false);
  });

  // orval pins js-yaml 4.3.2 and miniflare pins ws 8.23.1, both exactly. GHSA-2xrw-5p2q-h55j affects js-yaml 4 below
  // 4.3.3; GHSA-25qv-j4h4-x525 and GHSA-8862-65x6-997w affect ws 8 below 8.23.4.
  it('floors js-yaml 4 and ws 8 above the versions orval and miniflare pin', () => {
    const floors = DEPENDENCY_OVERRIDES.filter((o) => /^(js-yaml|ws)@/.test(o.selector));
    expect(floors.map((o) => [o.selector, o.floor])).toEqual([
      ['js-yaml@4', '^4.3.3'],
      ['ws@8', '^8.23.4'],
    ]);
    for (const [floor, pinned, fixed] of [
      ['^4.3.3', '4.3.2', '4.3.3'],
      ['^8.23.4', '8.23.1', '8.23.4'],
    ] as const) {
      expect(semver.satisfies(pinned, floor)).toBe(false);
      expect(semver.satisfies(fixed, floor)).toBe(true);
    }
  });

  // Every shape `overridesFor` can be asked about, measured on a gated,
  // lockfile-only resolution per shape. ESLint's minimatch: every component and
  // every database lints with ESLint 10, a bare root does not. @expo/fingerprint,
  // and the Jest and Sentry glob parents and react-native-svg's css-select: a
  // mobile app only. svgo's (through astro) and htmlparser2's: a website only.
  // js-yaml's (through orval): an HTTP worker, a go service and a mobile app. ws's
  // (through miniflare): a website, either kind of worker and a D1 database.
  const ESLINT = [
    'eslint@10>minimatch',
    '@eslint/config-array@0.23>minimatch',
    '@typescript-eslint/typescript-estree>minimatch',
  ];
  const EXPO = [
    '@expo/fingerprint>minimatch',
    '@jest/reporters@30>glob',
    'jest-config@30>glob',
    'jest-runtime@30>glob',
    '@sentry/bundler-plugins@10>glob',
    'test-exclude@7>glob',
    'test-exclude@7>minimatch',
    'babel-plugin-istanbul@6>test-exclude',
    'react-native-svg@15>css-select',
    'jsdom@26>parse5',
    '@types/jsdom@21>parse5',
  ];
  const WEBSITE = ['svgo@4>css-what', 'svgo@4>css-select', 'htmlparser2@9>domutils'];
  const JS_YAML = 'js-yaml@4';
  const WS = 'ws@8';
  it.each([
    ['nothing', [], [], []],
    ['a postgres database alone', [], [{ type: 'postgres' }], ESLINT],
    ['a d1 database alone', [], [{ type: 'd1' }], [...ESLINT, WS]],
    ['a d1 and a postgres database', [], [{ type: 'postgres' }, { type: 'd1' }], [...ESLINT, WS]],
    ['a worker alone', [{ type: 'worker' }], [], [...ESLINT, JS_YAML, WS]],
    ['a host of Durable Objects alone', [{ type: 'worker', role: 'durable-object' }], [], [...ESLINT, WS]],
    ['a worker and a d1 database', [{ type: 'worker' }], [{ type: 'd1' }], [...ESLINT, JS_YAML, WS]],
    ['a mobile app alone', [{ type: 'mobile' }], [], [...ESLINT, ...EXPO, JS_YAML]],
    [
      'a website and a postgres database',
      [{ type: 'website' }],
      [{ type: 'postgres' }],
      [...ESLINT, ...WEBSITE, WS],
    ],
    ['a go service and a d1 database', [{ type: 'go' }], [{ type: 'd1' }], [...ESLINT, JS_YAML, WS]],
    ['a go service alone', [{ type: 'go' }], [], [...ESLINT, JS_YAML]],
  ] as const)('overridesFor %s', (_label, components, databases, selectors) => {
    expect(overridesFor(components, databases).map((o) => o.selector)).toEqual(selectors);
  });

  it('loads backend go version and require entries', async () => {
    const sources = await getDependencySources();

    expect(sources.go.version).toBe('1.27.5');
    expect(sources.go.requires).toContainEqual({
      module: 'github.com/jackc/pgx/v5',
      version: 'v5.13.0',
    });
  });

  it('fails fast for missing catalog version lookups', async () => {
    const sources = await getDependencySources();

    expect(() => sources.catalogVersion('missing-package')).toThrow(
      'Missing catalog dependency source',
    );
  });

  it('keeps generated dependency templates source-backed', async () => {
    const templatePaths = [
      'root/package.json.eta',
      'root/pnpm-workspace.yaml.eta',
      'components/website/package.json.eta',
      'components/worker/base/package.json.eta',
      'databases/d1/package.json.eta',
      'components/go/go.mod.eta',
      'root/e2e/package.json.eta',
    ];

    const offenders: string[] = [];

    for (const templatePath of templatePaths) {
      const content = await readFile(path.join(TEMPLATES_DIR, templatePath), 'utf-8');
      const lines = content.split('\n');

      let inOverrides = false;
      let braceDepth = 0;

      lines.forEach((line, index) => {
        if (/"overrides"\s*:\s*\{/.test(line)) {
          inOverrides = true;
          braceDepth = 1;
          return;
        }
        if (inOverrides) {
          braceDepth += (line.match(/\{/g) ?? []).length;
          braceDepth -= (line.match(/\}/g) ?? []).length;
          if (braceDepth <= 0) inOverrides = false;
          return;
        }

        const jsonVersionLiteral = /^\s+"([^"]+)":\s+"(?:\^|~|>=|[0-9]+\.)/.exec(line);
        const yamlVersionLiteral = /^\s+[^<\s][^:]+:\s+(?:\^|~|>=|[0-9]+\.)/.exec(line);
        const goVersionLiteral = /^\s*(?:go\s+[0-9]+\.|[\w./-]+\s+v[0-9]+\.)/.exec(line);

        if (jsonVersionLiteral?.[1] === 'version') return;

        if (jsonVersionLiteral || yamlVersionLiteral || goVersionLiteral) {
          offenders.push(`${templatePath}:${index + 1}: ${line.trim()}`);
        }
      });
    }

    expect(offenders).toEqual([]);
  });
});

describe('the worker compat date', () => {
  it('is a date no newer than the runtime of the wrangler it was taken for supports', async () => {
    const { compatibility } = await getDependencySources();

    expect(compatibility.compatibilityDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    // workerd's version carries the newest date its runtime supports: 1.20261117.1 supports up to 2026-11-17.
    const supported = /^1\.(\d{4})(\d{2})(\d{2})\.\d+$/.exec(compatibility.workerd);
    expect(supported, `workerd ${compatibility.workerd}`).not.toBeNull();
    const [, year, month, day] = supported!;
    expect(compatibility.compatibilityDate <= `${year}-${month}-${day}`).toBe(true);
  });

  it("was taken for a wrangler at or below the catalog's, whose newer runtime supports it too", async () => {
    const sources = await getDependencySources();

    expect(isExactVersion(sources.compatibility.wrangler)).toBe(true);
    expect(semver.lte(sources.compatibility.wrangler, sources.catalogVersion('wrangler'))).toBe(
      true,
    );
  });

  it("is the date a rendered worker's wrangler.toml takes", async () => {
    const sources = await getDependencySources();
    const rendered = await renderTemplate(
      path.join(TEMPLATES_DIR, 'components/worker/base/wrangler.toml.eta'),
      {
        projectName: 'dated',
        org: 'test-org',
        orgRepo: 'test-org/dated',
        domain: 'dated.example.com',
        components: [],
        databases: [],
        bindings: [],
        componentName: 'api',
        componentPath: 'edge/workers/api',
        dependencies: {
          ...sources,
          compatibility: { ...sources.compatibility, compatibilityDate: '2000-01-02' },
        },
      },
    );

    expect(rendered.match(/^compatibility_date = .*$/gm)).toStrictEqual([
      'compatibility_date = "2000-01-02"',
    ]);
  });
});
