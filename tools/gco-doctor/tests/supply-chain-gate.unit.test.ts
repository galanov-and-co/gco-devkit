/**
 * UNIT — `supply-chain-gate`: the CI half of the dependency-maturity guard.
 *
 * WHY THIS RULE IS WORTH ITS OWN TEST FILE, WRITTEN IN BOTH DIRECTIONS. It reports through
 * `checks / Project Standards Check`, a REQUIRED check with no bypass actors in the
 * repositories that carry it. A required check that cannot fail is worse than no check,
 * and a required check that fires where no rule stands behind it is a check a maintainer
 * is right to route around — so every row below is asserted red against the violating
 * tree AND green against the compliant one.
 *
 * The three-state applicability is the load-bearing part and is tested as such: the same
 * widened exclude list is an ERROR with a mobile component declared and NOT AN ISSUE AT
 * ALL without one. That is not leniency, it is scope: `mobile/security.md` §5 does not
 * reach a non-mobile repository, and the sanctioned `# gco-emergency:` exemption
 * `20260814` adds in gco-iam would otherwise be unmergeable behind a required check whose
 * only recovery path is a new major published over npm.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readManifest } from '../src/manifest.js';
import type { ProjectManifest } from '../src/manifest.js';
import { expoBearingCatalogs } from '../src/rules/expo-notifier.js';
import {
  GATE_SCRIPT,
  MINIMUM_RELEASE_AGE,
  PERMITTED,
  stripInlineComment,
  supplyChainGateRule,
} from '../src/rules/supply-chain-gate.js';
import type { RuleResult } from '../src/types.js';

const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'supply-chain-gate',
);

let root: string;
let logged: string[];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'gco-supply-chain-'));
  logged = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map((a) => String(a)).join(' '));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function manifest(components: ProjectManifest['spec']['components']): ProjectManifest {
  return {
    name: 'demo',
    spec: {
      org: 'galanov-and-co',
      domain: 'demo.dev',
      i18n: { defaultLocale: 'en', locales: ['en'] },
      components,
      databases: [],
    },
  };
}

const MOBILE = manifest([{ name: 'app', type: 'mobile', path: 'mobile/app' }]);
const NOT_MOBILE = manifest([{ name: 'api', type: 'worker', path: 'cloudflare/workers/api' }]);

function write(...lines: string[]): void {
  fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), `${lines.join('\n')}\n`);
}

/** The compliant shape: armed at the floor, the first-party scope and nothing else. */
const COMPLIANT = [
  'packages:',
  '  - mobile/app',
  '',
  'minimumReleaseAge: 10080',
  'minimumReleaseAgeExclude:',
  "  - '@galanov-and-co/*'",
];

function messages(results: RuleResult[]): string {
  return results.map((r) => `${r.message} ${r.action}`).join('\n');
}

/** An Expo project's workspace: armed, the given exclude entries, and a catalog pinning `expo`. */
function writeExpo(...entries: string[]): void {
  write(
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude:',
    ...entries.map((entry) => `  - '${entry}'`),
    'catalogs:',
    '  expo:',
    "    expo: '57.0.12'",
  );
}

describe('applicability — three states, so the rule ships zero new failures', () => {
  it('state 1: a mobile component gets the full assertions, at error severity', async () => {
    write(...COMPLIANT.slice(0, 4), 'minimumReleaseAgeExclude:', "  - '@expo/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('error');
    expect(results[0]?.resource).toBe('project');
    expect(results[0]?.file).toBe('pnpm-workspace.yaml');
    expect(results[0]?.message).toContain('@expo/*');
  });

  it('state 2: no mobile component — the gate must be ARMED, and the exclude is not policed', async () => {
    // THE SAME FILE as the row above, differing only in the manifest. Assertion 4 is not
    // evaluated here: gco-iam is not a mobile repository, `mobile/security.md` §5 does not
    // reach it, and `20260814` adds a sanctioned `# gco-emergency:` entry there behind a
    // required check with no bypass actors.
    write(...COMPLIANT.slice(0, 4), 'minimumReleaseAgeExclude:', "  - '@expo/*'");

    const results = await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(results).toEqual([]);
    expect(logged.join('\n')).toContain('not policed');
  });

  it('state 2 still fails a DISARMED gate — armed is asserted, contents are not', async () => {
    write('minimumReleaseAge: 1440', 'minimumReleaseAgeExclude:', "  - '@expo/*'");

    const results = await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('1440');
    expect(results[0]?.severity).toBe('error');
  });

  it('state 3: neither a mobile component nor a gate — one warning, exit status unchanged', async () => {
    write('packages:', '  - tools/*');

    const results = await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('warn');
    expect(messages(results)).toContain('portfolio/rules/tech-stack.md §4');
  });

  it('state 3 also covers a repository with no pnpm workspace at all', async () => {
    const results = await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('warn');
  });

  it('state 4: no .gco.spec.json — the rule never runs, because the manifest read fails first', async () => {
    // The doctor reads the manifest before any rule; a repository with no manifest exits
    // there. This is the only guard the "never runs" state has, so it is asserted rather
    // than assumed.
    await expect(readManifest(root)).rejects.toThrow('No .gco.spec.json found');
  });
});

describe('assertion 1 — unreadable, empty or unparseable: the run DID NOT HAPPEN', () => {
  it('prefixes an unreadable file with the did-not-run marker', async () => {
    // A DIRECTORY where the file belongs: deterministic on every platform and every user,
    // unlike a chmod that a root-owned CI container would ignore.
    fs.mkdirSync(path.join(root, 'pnpm-workspace.yaml'));

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.severity).toBe('error');
  });

  it('reports an ABSENT file as did-not-run for a mobile project', async () => {
    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
  });

  it('reports an EMPTY file as did-not-run rather than as an unarmed gate', async () => {
    write('   ');

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('empty');
  });

  it('refuses a block that continues after a column-0 comment instead of guessing', async () => {
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      '# a banner at column 0',
      "  - '@expo/*'",
    );

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('column 0');
  });

  it('refuses a flow-form exclude rather than reading zero entries out of it', async () => {
    write('minimumReleaseAge: 10080', "minimumReleaseAgeExclude: ['@expo/*']");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('inline value');
  });

  it('refuses a SECOND exclude key — the one place a re-added exemption could hide', async () => {
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      "minimumReleaseAgeExclude: ['@expo/*']",
    );

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('2 top-level `minimumReleaseAgeExclude` keys');
  });
});

describe('assertion 2 — an exclude present with NO minimumReleaseAge', () => {
  it('errors: the exclude is inert, and reads as mitigation that is not running', async () => {
    write('minimumReleaseAgeExclude:', "  - 'lefthook'");

    const results = await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('error');
    expect(results[0]?.message).toContain('INERT');
    expect(results[0]?.line).toBe(1);
  });

  it('fires with a mobile component too — it is not the mobile-scoped assertion', async () => {
    write('minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('INERT');
  });

  it('says "not armed at all" when there is no exclude either', async () => {
    write('packages:', '  - mobile/app');

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('not armed at all');
  });
});

describe('assertion 3 — the gate value', () => {
  it('errors below the 7-day floor', async () => {
    write('minimumReleaseAge: 1440', 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain(`the floor is ${MINIMUM_RELEASE_AGE} min`);
  });

  it('accepts exactly the floor', async () => {
    write(...COMPLIANT);

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
  });

  it('PARSE FIX: a duplicated key is a did-not-run, not a first-match-wins verdict', async () => {
    // A first-match-wins reader graded `10080` and passed a file pnpm refuses to load.
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      'minimumReleaseAge: 60',
    );

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('2 top-level `minimumReleaseAge` keys');
    expect(results[0]?.message).toContain('"60"');
    expect(results[0]?.line).toBe(4);
  });

  it('PARSE FIX: a string duration names the real problem, not "not armed at all"', async () => {
    write("minimumReleaseAge: '10 years'", 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('not integer minutes');
    expect(results[0]?.message).toContain('SILENTLY IGNORES');
    expect(results[0]?.message).not.toContain('not armed at all');
  });

  it('PARSE FIX: the string form is refused, never accepted — "7 days" fails too', async () => {
    // pnpm HONOURS "7 days", so a looser pattern would read this as compliant. It is
    // still refused: the safe form is integer minutes, and a reader that accepts one
    // duration string has to accept "10 years", which silently disarms the gate.
    write("minimumReleaseAge: '7 days'", 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('not integer minutes');
  });

  it('refuses a malformed scalar rather than guessing at the value', async () => {
    write("minimumReleaseAge: '10080", 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain('does not read as a YAML scalar');
  });
});

describe('assertion 4 is keyed on the WORKSPACE, not on the manifest', () => {
  // gco-devkit#320 Must Fix 1, and it is the H1 defect running the other direction.
  // pnpm honours `minimumReleaseAgeExclude` whatever `.gco.spec.json` says, so keying
  // the exclude-contents check on a declared `mobile` component let a workspace keep
  // `@expo/*`, `expo-*` and `react-native` exempt by declaring its component a worker.
  // Measured before the fix: identical workspace files, only the manifest differing,
  // gave exit 1 with a mobile component and exit 0 with a worker one — the exemptions
  // live in both trees.
  const WIDENED_WITH_EXPO_CATALOG = [
    'minimumReleaseAge: 10080',
    'minimumReleaseAgeExclude:',
    "  - '@galanov-and-co/*'",
    "  - '@expo/*'",
    "  - 'expo-*'",
    "  - 'react-native'",
    'catalogs:',
    '  expo:',
    "    expo: '57.0.12'",
  ];

  it('polices the exclude when a named catalog pins expo, whatever the manifest says', async () => {
    write(...WIDENED_WITH_EXPO_CATALOG);

    // The SAME file, graded under BOTH manifests. Before the fix the second returned [].
    for (const spec of [MOBILE, NOT_MOBILE]) {
      const results = await supplyChainGateRule.run(root, spec);
      expect(results).toHaveLength(1);
      expect(results[0]?.message).toContain('3 entries');
      for (const entry of ['@expo/*', 'expo-*', 'react-native']) {
        expect(results[0]?.message).toContain(entry);
      }
    }
  });

  it('agrees with expo-notifier about what an Expo project is', async () => {
    // The contradiction the widening removes: `expo-notifier` keys on
    // `catalogs.<name>.expo`, so the worker-manifest tree above had one rule demanding a
    // scheduled SDK notifier while this one declined to police the SDK's own exemption
    // list. Both now answer through ONE detector.
    write(...WIDENED_WITH_EXPO_CATALOG);
    const source = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf-8');

    expect(expoBearingCatalogs(source).map((c) => c.name)).toEqual(['expo']);
    expect(await supplyChainGateRule.run(root, NOT_MOBILE)).toHaveLength(1);
  });

  it('leaves a repository with no catalogs and no mobile component out of scope', async () => {
    // THE SCOPING IS STILL LOAD-BEARING, and this is the case it exists for. gco-iam
    // requires `checks / Project Standards Check` and its pnpm-workspace.yaml declares no
    // `catalogs:` key at all, so the sanctioned version-pinned `# gco-emergency:` waiver
    // the 20260814 plan adds there must stay unpoliced by this assertion.
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      "  - 'lefthook'",
    );

    expect(await supplyChainGateRule.run(root, NOT_MOBILE)).toEqual([]);
    expect(logged.join('\n')).toContain('no named catalog pinning');
  });

  it('does not widen on a catalog that pins something other than expo', async () => {
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      "  - 'lefthook'",
      'catalogs:',
      '  tooling:',
      "    prettier: '3.9.6'",
    );

    expect(await supplyChainGateRule.run(root, NOT_MOBILE)).toEqual([]);
  });
});

describe('assertion 4 — the exclude contents, EXPO PROJECTS ONLY', () => {
  it('names every entry beyond the first-party scope, not a count', async () => {
    write(
      'minimumReleaseAge: 10080',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'",
      "  - '@expo/*'",
      "  - 'expo-*'",
      "  - 'react-native'",
    );

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('3 entries');
    for (const entry of ['@expo/*', 'expo-*', 'react-native']) {
      expect(results[0]?.message).toContain(entry);
    }
  });

  it('carries the ERR_PNPM_NO_MATURE_MATCHING_VERSION sentence', async () => {
    write('minimumReleaseAge: 10080', 'minimumReleaseAgeExclude:', "  - 'expo'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(messages(results)).toContain(
      'If you arrived here from ERR_PNPM_NO_MATURE_MATCHING_VERSION, it has two causes, and ' +
        'widening this list fixes neither: an exact catalog pin whose target is younger than the ' +
        'gate, fixed by lowering that pin (the `expo` target among them); or an exact-pinned ' +
        'transitive child still inside its release window, fixed by re-running the install once ' +
        'that window has passed, never by changing the catalog.',
    );
  });

  it('errors when the first-party scope is missing', async () => {
    write('minimumReleaseAge: 10080', 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/i18n'");

    const results = await supplyChainGateRule.run(root, MOBILE);

    // An exact first-party NAME is not the first-party SCOPE: it is both an extra entry
    // and a missing one, and the extra is reported first.
    expect(results[0]?.message).toContain('@galanov-and-co/i18n');
  });

  it('errors when the exclude key is absent entirely', async () => {
    write('minimumReleaseAge: 10080');

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('no top-level `minimumReleaseAgeExclude` key');
  });

  it('PARSE FIX: a trailing comment on the permitted entry passes — it is not a violation', async () => {
    // Before the fix the comment rode into the entry value, the entry failed to match the
    // permitted list, and a correctly-written file was reported as a SECURITY VIOLATION.
    write(
      'minimumReleaseAge: 10080  # 7 days',
      'minimumReleaseAgeExclude:',
      "  - '@galanov-and-co/*'  # first-party, consumed the day it is cut",
    );

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
    expect(logged.join('\n')).toContain('@galanov-and-co/*');
  });

  it('a `#` with no leading whitespace stays part of the value', async () => {
    write('minimumReleaseAge: 10080', 'minimumReleaseAgeExclude:', '  - some#name');

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results[0]?.message).toContain('some#name');
  });
});

describe('assertion 5 — positive evidence, named and not counted', () => {
  it('prints the armed value and the permitted entry BY NAME', async () => {
    write(...COMPLIANT);

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toEqual([]);
    const evidence = logged.join('\n');
    expect(evidence).toContain(`armed at ${MINIMUM_RELEASE_AGE} min (7 days)`);
    expect(evidence).toContain(PERMITTED[0]!);
  });

  it('says what it did NOT police in the non-mobile state', async () => {
    write(...COMPLIANT);

    await supplyChainGateRule.run(root, NOT_MOBILE);

    expect(logged.join('\n')).toContain(`armed at ${MINIMUM_RELEASE_AGE} min`);
    expect(logged.join('\n')).toContain('no mobile component');
  });

  it('prints nothing at all when the check found a violation', async () => {
    write('minimumReleaseAge: 1440', 'minimumReleaseAgeExclude:', "  - '@galanov-and-co/*'");

    await supplyChainGateRule.run(root, MOBILE);

    expect(logged).toEqual([]);
  });
});

describe("dated security exemptions — read from the project's own check-maturity-gate.mjs", () => {
  const firstParty = '@galanov-and-co/*';
  const entry = 'cross-spawn@7.1.2';
  const instant = '2026-12-06T03:58:00Z';
  const before = new Date('2026-12-01T00:00:00Z');

  /** The template's shape: `const TEMPORARY = [` rows `];`, around the rest of a script. */
  function writeScript(...body: string[]): void {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.writeFileSync(
      path.join(root, GATE_SCRIPT),
      [
        "const PERMITTED = ['@galanov-and-co/*'];",
        '',
        ...body,
        '',
        'const MINIMUM_RELEASE_AGE = 10080;',
        '',
      ].join('\n'),
    );
  }

  function writeDated(...rows: string[]): void {
    writeScript('const TEMPORARY = [', ...rows, '];');
  }

  const row = (name: string, at: string): string => `  ['${name}', Date.parse('${at}')],`;

  function at(time: Date | string): void {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(time));
  }

  it('admits a listed entry before its instant and names it in positive evidence', async () => {
    at(before);
    writeExpo(firstParty, entry);
    writeDated('  // GHSA-ghv9-86vm-4v8m: 7.1.2 is the newest 7.x.', '', row(entry, instant));

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
    expect(logged.join('\n')).toContain(entry);
    expect(logged.join('\n')).toContain(firstParty);
  });

  it.each([
    ['1 ms before the instant', Date.parse(instant) - 1, true],
    ['at the instant', Date.parse(instant), false],
    ['after the instant', Date.parse(instant) + 86_400_000, false],
  ])('%s: admitted is %s', async (_label, now, admitted) => {
    at(new Date(now));
    writeExpo(firstParty, entry);
    writeDated(row(entry, instant));

    const results = await supplyChainGateRule.run(root, MOBILE);

    if (admitted) {
      expect(results).toEqual([]);
      return;
    }
    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('error');
    expect(results[0]?.file).toBe('pnpm-workspace.yaml');
    expect(results[0]?.message).toContain('past its removal instant');
    expect(results[0]?.message).toContain(entry);
    expect(results[0]?.message).toContain('2026-12-06T03:58:00.000Z');
    expect(results[0]?.action).toContain(GATE_SCRIPT);
    expect(results[0]?.action).toContain('pnpm-workspace.yaml');
  });

  it('passes once an expired entry leaves the exclude, even if the script still lists it', async () => {
    at(new Date(Date.parse(instant) + 1));
    writeExpo(firstParty);
    writeDated(row(entry, instant));

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
  });

  it.each(['2026-13-45T00:00:00Z', 'next week', ''])(
    'a non-finite instant %j is DID NOT RUN, never an exemption that never matures',
    async (bad) => {
      at(before);
      writeExpo(firstParty, entry);
      writeDated(row(entry, bad));

      const results = await supplyChainGateRule.run(root, MOBILE);

      expect(results).toHaveLength(1);
      expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
      expect(results[0]?.message).toContain('unparseable removal instant');
      expect(results[0]?.file).toBe(GATE_SCRIPT);
    },
  );

  it.each(['cross-spawn@7.1.3', 'fast-uri@3.1.9', '@expo/*'])(
    'an entry the script does not list (%s) fails',
    async (unlisted) => {
      at(before);
      writeExpo(firstParty, unlisted);
      writeDated(row(entry, instant));

      const results = await supplyChainGateRule.run(root, MOBILE);

      expect(results).toHaveLength(1);
      expect(results[0]?.message).toContain('beyond the first-party scope');
      expect(results[0]?.message).toContain(unlisted);
    },
  );

  it.each([
    ['no TEMPORARY at all', ['const OTHER = [];']],
    [
      'the legacy Map shape',
      ['const TEMPORARY = new Map([', `  ['${entry}', '${instant}'],`, ']);'],
    ],
    ['a row with a range', ['const TEMPORARY = [', row('cross-spawn@^7.1.2', instant), '];']],
    [
      'a row with a bare string instant',
      ['const TEMPORARY = [', `  ['${entry}', '${instant}'],`, '];'],
    ],
    ['a one-line list with rows', [`const TEMPORARY = [['${entry}', Date.parse('${instant}')]];`]],
    ['two declarations', ['const TEMPORARY = [];', 'const TEMPORARY = [];']],
  ])('an unreadable TEMPORARY block (%s) is DID NOT RUN', async (_label, body) => {
    at(before);
    writeExpo(firstParty, entry);
    writeScript(...body);

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.file).toBe(GATE_SCRIPT);
  });

  it('a list that is never closed is DID NOT RUN, from the never-closed branch', async () => {
    at(before);
    writeExpo(firstParty, entry);
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, GATE_SCRIPT), `const TEMPORARY = [\n${row(entry, instant)}\n`);

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('never closed');
  });

  it('a script that exists but cannot be read is DID NOT RUN, not an absent one', async () => {
    at(before);
    writeExpo(firstParty, entry);
    fs.mkdirSync(path.join(root, GATE_SCRIPT), { recursive: true }); // EISDIR on read

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain(`cannot read ${GATE_SCRIPT}`);
  });

  it('every could-not-run names the row form and the entries it cannot admit', async () => {
    at(before);
    writeExpo(firstParty, entry);
    writeScript('const TEMPORARY = new Map([', `  ['${entry}', '${instant}'],`, ']);');

    const [result] = await supplyChainGateRule.run(root, MOBILE);

    expect(result?.action).toContain("Date.parse('<ISO instant>')");
    expect(result?.action).toContain(`\`${entry}\` cannot be admitted`);
  });

  describe('a first-party-only exclude never needs the dated list', () => {
    it.each([
      [
        'the legacy Map shape',
        ['const TEMPORARY = new Map([', `  ['fast-uri@3.1.9', '2026-10-26T23:05:26Z'],`, ']);'],
      ],
      ['no TEMPORARY at all (a pre-#1680 scaffold)', ['const OTHER = [];']],
      ['a non-finite instant', ['const TEMPORARY = [', row(entry, 'next week'), '];']],
    ])('passes with %s', async (_label, body) => {
      writeExpo(firstParty);
      writeScript(...body);

      expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
    });

    it('passes with no script at all', async () => {
      writeExpo(firstParty);

      expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
    });
  });

  it('a third-party entry with no script is DID NOT RUN', async () => {
    at(before);
    writeExpo(firstParty, entry);

    const results = await supplyChainGateRule.run(root, MOBILE);

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('supply-chain gate check DID NOT RUN:');
    expect(results[0]?.message).toContain(`${GATE_SCRIPT} is missing`);
    expect(results[0]?.file).toBe(GATE_SCRIPT);
  });

  it("the template's empty list reads as no dated entries", async () => {
    writeExpo(firstParty);
    writeScript('const TEMPORARY = [];');

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
  });

  it('the scope is unchanged: a non-Expo, non-mobile project never reads the script', async () => {
    write(
      ...COMPLIANT.slice(0, 4),
      'minimumReleaseAgeExclude:',
      `  - '${firstParty}'`,
      `  - '${entry}'`,
    );
    writeScript('const TEMPORARY = new Map([]);');

    expect(await supplyChainGateRule.run(root, NOT_MOBILE)).toEqual([]);
  });

  it('still requires the first-party scope and rejects a duplicate dated entry', async () => {
    at(before);
    writeDated(row(entry, instant));

    writeExpo(entry);
    expect(messages(await supplyChainGateRule.run(root, MOBILE))).toContain(
      'missing the first-party scope',
    );

    writeExpo(firstParty, entry, entry);
    expect(messages(await supplyChainGateRule.run(root, MOBILE))).toContain('duplicate');
  });
});

describe('stripInlineComment — the shared scalar reader', () => {
  it.each([
    ["'@galanov-and-co/*'  # note", "'@galanov-and-co/*'"],
    ['10080  # 7 days', '10080'],
    ['some#name', 'some#name'],
    ['10080', '10080'],
  ])('reads %j as %j', (input, expected) => {
    expect(stripInlineComment(input)).toBe(expected);
  });

  it.each([
    ["'@galanov-and-co/*", 'an unterminated quote'],
    ["'@galanov-and-co/*' junk", 'junk after the closing quote'],
    ["@galanov-and-co/*'", 'a bare scalar carrying a stray quote'],
  ])('refuses %j — %s', (input) => {
    expect(stripInlineComment(input)).toBeNull();
  });
});

describe('CRLF', () => {
  it('grades a Windows checkout rather than calling it unreadable', async () => {
    fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'), `${COMPLIANT.join('\r\n')}\r\n`);

    expect(await supplyChainGateRule.run(root, MOBILE)).toEqual([]);
  });
});

describe('the committed fixtures — each one is the proof of a claim in the plan', () => {
  async function grade(fixture: string): Promise<RuleResult[]> {
    const dir = path.join(FIXTURES, fixture);
    return supplyChainGateRule.run(dir, await readManifest(dir));
  }

  it('widened-exclude: assertion 4 red, in place of a proof against a live repository', async () => {
    const results = await grade('widened-exclude');

    expect(results).toHaveLength(1);
    expect(results[0]?.severity).toBe('error');
    expect(results[0]?.message).toContain('@expo/*');
  });

  it('exclude-without-gate: assertion 2 red — it has no live repository to fire against', async () => {
    const results = await grade('exclude-without-gate');

    expect(results).toHaveLength(1);
    expect(results[0]?.message).toContain('INERT');
  });

  it('trailing-comment: green', async () => {
    expect(await grade('trailing-comment')).toEqual([]);
  });

  it('duplicate-age-key: did-not-run', async () => {
    expect((await grade('duplicate-age-key'))[0]?.message).toContain(
      'supply-chain gate check DID NOT RUN:',
    );
  });

  it('string-duration: names the real problem', async () => {
    expect((await grade('string-duration'))[0]?.message).toContain('not integer minutes');
  });
});

describe('registration', () => {
  it('is in the runner — the registration IS the control', async () => {
    const { rules } = await import('../src/runner.js');

    expect(rules.map((rule) => rule.name)).toContain('supply-chain-gate');
  });
});
