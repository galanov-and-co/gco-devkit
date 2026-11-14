import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { describe, expect, it } from 'vitest';
import * as yaml from 'yaml';
import {
  DEPENDENCY_OVERRIDES,
  PEER_ALLOWANCES,
  getDependencySources,
  overridesFor,
} from './sources.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.resolve(__dirname, '../../templates');
const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('dependency sources', () => {
  it('loads pnpm catalog versions', async () => {
    const sources = await getDependencySources();

    expect(sources.catalogVersion('typescript')).toBe('^6.0.3');
    expect(sources.catalogVersion('@eslint/js')).toBe('^10.0.1');
  });

  it('keeps first-party shared packages on published floor ranges', async () => {
    const sources = await getDependencySources();

    // A bare version defeats the maturity-gate fallback: if that exact publish
    // is still younger than seven days, pnpm has no mature version to choose.
    // A major's release PR widens the line to `^<new>.0.0 || <old>`, a ` || ` list of such floors.
    const floors = /^\^\d+\.\d+\.0(?: \|\| \^\d+\.\d+\.0)*$/;
    for (const loose of ['2.2.0', '^2.2.1', '^3.0.0 || 2.2.0']) expect(loose).not.toMatch(floors);
    expect(sources.catalogVersion('@galanov-and-co/eslint-rules')).toMatch(floors);
  });

  it('provides every React Native Intl polyfill peer from the catalog', async () => {
    const sources = await getDependencySources();

    expect(
      [
        '@formatjs/intl-getcanonicallocales',
        '@formatjs/intl-locale',
        '@formatjs/intl-pluralrules',
        '@formatjs/intl-numberformat',
        '@formatjs/intl-datetimeformat',
        '@formatjs/intl-relativetimeformat',
        '@formatjs/intl-listformat',
      ].map((name) => sources.catalogVersion(name)),
    ).toEqual([
      '^3.0.0',
      '^5.0.0',
      '6.3.15',
      '9.4.3',
      '7.8.1',
      '12.3.15',
      '8.3.15',
    ]);
  });

  // gco-devkit#892. Each FormatJS pin must satisfy every range the shipped i18n-cli and i18n declare: a pin outside
  // them (7.7.0 against ^7.8.0) is red. This does not catch #892's own failure, a pin inside the range but below the
  // release the tool's caret resolves to (7.8.0 against a resolved 7.8.1): that needs the registry, and
  // gco-devkit#893 removes the comparison instead.
  it('pins every FormatJS package within the ranges the shipped i18n-cli and i18n declare', async () => {
    const sources = await getDependencySources();
    const declared = async (manifest: string, field: 'dependencies' | 'peerDependencies') =>
      (JSON.parse(await readFile(path.join(REPO_ROOT, manifest), 'utf-8')) as Record<
        string,
        Record<string, string>
      >)[field] ?? {};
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

  // Three hand-kept copies name the FormatJS packages/i18n's suites ran on: its devDependencies, this catalog and the
  // i18n README's "FormatJS versions tested". The README must name exactly the devDependency versions, and every
  // catalog entry must be that exact version, so a scaffolded app installs what was tested. The two exceptions are
  // intl-getcanonicallocales and intl-locale, which only the React Native entry uses and which pass at their majors'
  // first releases: the catalog keeps a caret range for each. A scaffolded app may resolve a newer release in that
  // major, and the test requires only that the range admits the tested version.
  it('keeps the catalog FormatJS and the i18n README on the versions packages/i18n tests', async () => {
    const sources = await getDependencySources();
    const tested = Object.fromEntries(
      Object.entries(
        (
          JSON.parse(await readFile(path.join(REPO_ROOT, 'packages/i18n/package.json'), 'utf-8')) as {
            devDependencies: Record<string, string>;
          }
        ).devDependencies,
      ).filter(([name]) => name.startsWith('@formatjs/intl-')),
    );
    const readme = await readFile(path.join(REPO_ROOT, 'packages/i18n/README.md'), 'utf-8');
    const paragraph = /\*\*FormatJS versions tested:\*\*([\s\S]*?)\sthe\s+package's\s+devDependencies/.exec(readme)?.[1];
    expect(paragraph).toBeDefined();
    const named = Object.fromEntries(
      [...(paragraph ?? '').matchAll(/\b(intl-[a-z]+) (\d+\.\d+\.\d+)/g)].map(([, name, version]) => [
        `@formatjs/${name}`,
        version,
      ]),
    );
    const catalog = Object.fromEntries(
      Object.entries(sources.catalog).filter(([name]) => name.startsWith('@formatjs/intl-')),
    );

    expect(Object.keys(tested).length).toBe(7);
    expect(Object.keys(catalog).sort()).toEqual(Object.keys(tested).sort());
    expect(named).toEqual(tested);
    const ranged = new Set(['@formatjs/intl-getcanonicallocales', '@formatjs/intl-locale']);
    const drift: string[] = [];
    for (const [name, version] of Object.entries(tested)) {
      const pin = catalog[name] ?? '';
      const agrees = ranged.has(name)
        ? semver.validRange(pin) !== null && semver.satisfies(version, pin)
        : semver.valid(pin) !== null && pin === version;
      if (!agrees) drift.push(`${name}: catalog ${pin}, packages/i18n tests ${version}`);
    }
    expect(drift).toEqual([]);
  });

  // gco-devkit#593, gco-devkit#637. The floor is the first undici 7 clear of
  // every published 7.x advisory: GHSA-3wwx-pv8p-q78v and the batch beside it
  // are fixed in 7.29.1, and GHSA-xjj6-f33q-929c, GHSA-4qv8-2p9j-2685 and
  // GHSA-f72v-6w45-q472 in 7.30.1 (published 2026-10-15T14:18Z, so past the
  // scaffold's 7-day gate with no exemption). A `^7.29.0` floor admitted the
  // affected 7.29.0 itself.
  it('floors undici 7 at the first release clear of every published 7.x advisory', () => {
    const [undici] = DEPENDENCY_OVERRIDES;
    expect(undici?.floor).toBe('^7.30.1');
    // Non-vacuity: the floor refuses every version an advisory names.
    for (const affected of ['7.28.0', '7.29.0', '7.29.1', '7.30.0']) {
      expect(semver.satisfies(affected, undici?.floor ?? '')).toBe(false);
    }
    expect(semver.satisfies('7.30.1', undici?.floor ?? '')).toBe(true);
  });

  // The RETIRE line is what a human acts on, so its facts are pinned: the
  // releases through which each exact pin was measured (pool-workers 0.23.0 and
  // wrangler 4.152.0 still pin undici below 7.30.1 through miniflare), and the
  // moment orval 8.45.0, the first orval whose @scalar/json-magic pins 7.30.1,
  // clears the 7-day maturity gate (published 2026-10-25T12:33Z).
  it('names the retirement facts in the undici@7 override', () => {
    expect(
      DEPENDENCY_OVERRIDES.filter((o) => o.selector === 'undici@7').map((o) => ({
        selector: o.selector,
        floor: o.floor,
        facts: o.expiry.match(/\b\d+\.\d+\.\d+\b|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/g),
      })),
    ).toEqual([
      {
        selector: 'undici@7',
        floor: '^7.30.1',
        facts: ['7.30.1', '7.30.1', '0.23.0', '4.152.0', '8.45.0', '0.16.1', '7.30.1', '2026-11-01T12:33Z'],
      },
    ]);
  });

  // gco-devkit#1172. GHSA-3g3m-2fjr-6pw4 affects glob 9.0.0 up to 14.0.2.
  it('floors @expo/fingerprint glob at the first release clear of GHSA-3g3m-2fjr-6pw4', () => {
    const glob = DEPENDENCY_OVERRIDES.find((o) => o.selector === '@expo/fingerprint>glob');
    expect(glob?.floor).toBe('^14.0.3');
    for (const affected of ['13.0.6', '13.0.7', '14.0.1']) {
      expect(semver.satisfies(affected, glob?.floor ?? '')).toBe(false);
    }
    expect(semver.satisfies('14.0.3', glob?.floor ?? '')).toBe(true);
  });

  // gco-devkit#1172. GHSA-g3hv-75wg-m249 affects every minimatch below 11.0.1,
  // and the parents' ranges admit 10 at most. The parents are named, and
  // eslint and config-array by major, because two consumers cannot take 11:
  // eslint-plugin-import-x 4.17.1 imports `makeRe`, which 11 removed, and a
  // mobile app's eslint 9 → config-array 0.21 call minimatch 3's default export.
  it('floors minimatch at 11.0.1 under the ESLint and Expo parents only', () => {
    const minimatch = DEPENDENCY_OVERRIDES.filter((o) => o.selector.endsWith('>minimatch'));
    expect(minimatch.map((o) => [o.selector, o.floor])).toEqual([
      ['eslint@10>minimatch', '^11.0.1'],
      ['@eslint/config-array@0.23>minimatch', '^11.0.1'],
      ['@typescript-eslint/typescript-estree>minimatch', '^11.0.1'],
      ['@expo/fingerprint>minimatch', '^11.0.1'],
    ]);
    for (const { floor } of minimatch) {
      expect(semver.satisfies('10.2.6', floor)).toBe(false);
      expect(semver.satisfies('11.0.1', floor)).toBe(true);
    }
    // Non-vacuity of the parent ranges: the mobile app's eslint 9 line stays out.
    expect(semver.satisfies('10.14.0', '10')).toBe(true);
    expect(semver.satisfies('9.39.5', '10')).toBe(false);
    expect(semver.satisfies('0.23.5', '0.23')).toBe(true);
    expect(semver.satisfies('0.21.2', '0.23')).toBe(false);
  });

  // Every shape `overridesFor` can be asked about, measured on a gated,
  // lockfile-only resolution per shape. undici: a worker, frontend, mobile app
  // or go service resolves undici 7 below the floor through orval and
  // pool-workers; a D1 database does too, through wrangler's miniflare 5
  // (7.29.1); a Postgres database and a bare root resolve no undici 7 at all,
  // where the checker grades the floor NOT USED and the weekly job strips it.
  // ESLint's minimatch: every component and every database lints with ESLint
  // 10, a bare root does not. @expo/fingerprint: a mobile app only.
  const UNDICI = ['undici@7'];
  const ESLINT = [
    'eslint@10>minimatch',
    '@eslint/config-array@0.23>minimatch',
    '@typescript-eslint/typescript-estree>minimatch',
  ];
  const EXPO = ['@expo/fingerprint>minimatch', '@expo/fingerprint>glob'];
  // orval: frontend, mobile and worker declare it, go reaches it through the
  // root's openapi-toolkit, and no database brings it.
  const COMMANDER = ['orval>commander', 'orval>@commander-js/extra-typings'];
  it.each([
    ['nothing', [], [], []],
    ['a postgres database alone', [], [{ type: 'postgres' }], ESLINT],
    ['a d1 database alone', [], [{ type: 'd1' }], [...UNDICI, ...ESLINT]],
    ['a d1 and a postgres database', [], [{ type: 'postgres' }, { type: 'd1' }], [...UNDICI, ...ESLINT]],
    ['a worker alone', [{ type: 'worker' }], [], [...UNDICI, ...ESLINT, ...COMMANDER]],
    ['a mobile app alone', [{ type: 'mobile' }], [], [...UNDICI, ...ESLINT, ...EXPO, ...COMMANDER]],
    [
      'a frontend and a postgres database',
      [{ type: 'frontend' }],
      [{ type: 'postgres' }],
      [...UNDICI, ...ESLINT, ...COMMANDER],
    ],
    ['a go service and a d1 database', [{ type: 'go' }], [{ type: 'd1' }], [...UNDICI, ...ESLINT, ...COMMANDER]],
  ] as const)('overridesFor %s', (_label, components, databases, selectors) => {
    expect(overridesFor(components, databases).map((o) => o.selector)).toEqual(selectors);
  });

  // The orval commander pair must stay a PAIR: every extra-typings the hold
  // admits must peer every commander the commander hold admits, or the scaffold
  // fails `strictPeerDependencies` again. The published peer ranges are read
  // from devkit's own lockfile, which records them for the extra-typings that
  // devkit's orval resolves. This catches a hold edited out of step (the
  // registry event that made the pair needed is the expo-doctor canary's to
  // see: it is the one job that installs a fresh scaffold). If devkit's
  // lockfile moves past 15.0.x, the hold is due to retire or move with it.
  it('holds orval commander and extra-typings on a minor that satisfies the peer', async () => {
    const hold = (child: string): string =>
      DEPENDENCY_OVERRIDES.find((o) => o.selector === `orval>${child}`)?.floor ?? '';
    const commanderHold = hold('commander');
    const typingsHold = hold('@commander-js/extra-typings');
    expect(semver.validRange(commanderHold)).not.toBeNull();
    expect(semver.validRange(typingsHold)).not.toBeNull();

    const lock = yaml.parse(await readFile(path.join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8')) as {
      packages: Record<string, { peerDependencies?: Record<string, string> }>;
    };
    const prefix = '@commander-js/extra-typings@';
    const peers = Object.entries(lock.packages)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, entry]) => [key.slice(prefix.length), entry] as const)
      .filter(([version]) => semver.valid(version) !== null && semver.satisfies(version, typingsHold))
      .map(([version, entry]) => [version, entry.peerDependencies?.['commander'] ?? ''] as const);
    // Non-vacuity: the lockfile holds at least one extra-typings inside the hold.
    expect(peers.length).toBeGreaterThan(0);
    for (const [version, peer] of peers) {
      expect({ version, peer, coherent: semver.subset(commanderHold, peer) }).toEqual({
        version,
        peer,
        coherent: true,
      });
    }
    // Non-vacuity of the check: the pair that broke the scaffold fails it.
    expect(semver.subset('~15.1.0', '~15.0.0')).toBe(false);
  });

  // gco-devkit#1098. Every @opentelemetry 2.x SDK package caps its api peer
  // below 1.10, and the 2.x line is what @sentry/node 10 (lighthouse's
  // dependency) peers on, so once api 1.10.0 clears the gate a fresh resolve
  // pairs it with core 2.12.0 and `strictPeerDependencies` fails the install.
  // The ranges below were copied by hand from the core, resources, sdk-trace and
  // sdk-trace-base 2.12.0 manifests on 2026-10-25 (the same across the 2.x
  // line), so this test cannot see a new release change them. The registry
  // guard is acceptance global setup at GCO_ACCEPTANCE_MINIMUM_RELEASE_AGE=0,
  // which resolves the real tree under strictPeerDependencies. Each consumer needs
  // its own allowance: pnpm matches `<consumer>><peer>`, and removing any one
  // of the four alone fails resolution again (measured on a full-multi-stack
  // scaffold, 2026-10-25).
  it('admits @opentelemetry/api 1.10 for every OpenTelemetry 2.x package that caps it', () => {
    const capped: Record<string, string> = {
      '@opentelemetry/core': '>=1.0.0 <1.10.0',
      '@opentelemetry/resources': '>=1.3.0 <1.10.0',
      '@opentelemetry/sdk-trace': '>=1.3.0 <1.10.0',
      '@opentelemetry/sdk-trace-base': '>=1.3.0 <1.10.0',
    };
    const misses: string[] = [];
    for (const [consumer, range] of Object.entries(capped)) {
      const selector = `${consumer}>@opentelemetry/api`;
      const allowance = PEER_ALLOWANCES.find((a) => a.selector === selector);
      // Non-vacuity: without an allowance the peer range really rejects 1.10.0.
      expect(semver.satisfies('1.10.0', range)).toBe(false);
      if (!allowance) {
        misses.push(`${selector}: no allowance`);
        continue;
      }
      if (!semver.satisfies('1.10.0', `${range} || ${allowance.allowed}`)) {
        misses.push(`${selector}: '${allowance.allowed}' does not admit 1.10.0`);
      }
      // Narrow: the allowance admits the 1.10 line only, not the next minor.
      if (semver.satisfies('1.11.0', allowance.allowed)) {
        misses.push(`${selector}: '${allowance.allowed}' also admits 1.11.0`);
      }
    }
    expect(misses).toEqual([]);
  });

  it('loads backend go version and require entries', async () => {
    const sources = await getDependencySources();

    expect(sources.go.version).toBe('1.26.11');
    expect(sources.go.requires).toContainEqual({
      module: 'github.com/jackc/pgx/v5',
      version: 'v5.10.0',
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
      'components/frontend/package.json.eta',
      'components/worker/package.json.eta',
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
