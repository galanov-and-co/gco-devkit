/**
 * structure — the scaffolded workspace's supply-chain maturity gate.
 *
 * The generated workspace ships a 7-day `minimumReleaseAge` and exempts the
 * FIRST-PARTY SCOPE AND NOTHING ELSE, bar a security exemption of one exact
 * version while it is younger than the window. That is what this file guards:
 * the Expo/React-Native family used to be exempted wholesale, which is what let
 * the tree float to Expo's newest release and drag in packages published hours
 * earlier — including bare-named packages pinned at exact versions the gate then
 * blocked with no fallback, leaving a freshly scaffolded app unable to install at
 * all. The exemption is gone; an SDK is adopted only once it is >= 8 days old, at
 * which point its whole blessed closure is mature and needs no exemption.
 *
 * THIS FILE USED TO BE VACUOUS, AND THE REPAIR IS THE POINT OF THE REWRITE. It
 * asserted
 *
 *     expect(ws?.minimumReleaseAgeExclude).toEqual([
 *       '@galanov-and-co/*', ...(await getDependencySources()).expoCoupledExemptions,
 *     ]);
 *
 * and its own header called that "drift-free … validates propagation, not a
 * frozen literal". It read its expectation from the same source the template
 * renders from, so both sides moved together and the only thing it could ever
 * fail on was the renderer failing to copy a list. Whatever the derivation
 * emitted, this agreed. The expectation below is written out by hand instead —
 * affordable now that the correct answer is one line, and the only form that can
 * disagree with the scaffolder.
 *
 * Asserted on BOTH `create` and `add`: the exclude block is a root-config
 * emission, and the add path re-renders the root workspace separately, so parity
 * between the two is its own property. STRUCTURAL only (generate, no install) —
 * cheap, always-run.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  readYamlFile,
  type GeneratedScaffold,
} from '../harness/index.js';

/** The whole standing exemption set (portfolio/rules/mobile/security.md §5). */
const STANDING_EXEMPTIONS = ['@galanov-and-co/*'];

/**
 * A security exemption (tech-stack.md §4): one exact `name@x.y.z`, the only other form the template may carry,
 * spelled as `.github/actions/release-age-exceptions` reads it. The weekly cleanup removes it, so none is named here.
 */
const EXACT = /^((?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/**
 * Entries the emitted list carried before full gating. Each is named so a
 * regression says WHICH one came back, not merely that the list grew — and so a
 * reviewer reading this file can see what the change actually withdrew.
 */
const WITHDRAWN_EXEMPTIONS = [
  '@expo/*',
  '@react-native/*',
  'expo',
  'expo-*',
  '@sentry/react-native',
  'babel-preset-expo',
  'eslint-config-expo',
  'jest-expo',
  'react-native',
  'react-native-reanimated',
  'react-native-safe-area-context',
  'react-native-screens',
  'react-native-svg',
  'react-native-web',
  'react-native-worklets',
];

interface WorkspaceMaturity {
  minimumReleaseAge?: number;
  minimumReleaseAgeExclude?: string[];
  strictPeerDependencies?: boolean;
  peerDependencyRules?: { allowedVersions?: Record<string, string> };
}

describe('structure — workspace maturity gate (mobile-only, create + add) [structure]', () => {
  let created: GeneratedScaffold;
  let added: GeneratedScaffold;

  beforeAll(async () => {
    const scenario = getScenario('mobile-only');
    created = await generateViaCreate(scenario, { generateLockfile: false });
    added = await generateViaAdd(scenario, { generateLockfile: false });
  }, 6 * 60_000);

  afterAll(async () => {
    if (created) await cleanupDir(created.scenarioDir);
    if (added) await cleanupDir(added.scenarioDir);
  });

  for (const mode of ['create', 'add'] as const) {
    describe(`${mode}-built`, () => {
      const workspace = async (): Promise<WorkspaceMaturity> => {
        const ws = (await readYamlFile(
          (mode === 'create' ? created : added).projectDir,
          'pnpm-workspace.yaml',
        )) as WorkspaceMaturity | null;
        // A missing or unparseable workspace file would make every assertion
        // below read `undefined` and several of them would pass on it.
        expect(ws, `${mode}: pnpm-workspace.yaml must parse`).not.toBeNull();
        return ws!;
      };

      it('arms the gate as integer minutes, never a duration string', async () => {
        // pnpm honours "7 days" but SILENTLY IGNORES "10 years", which turns the
        // cooldown off entirely while the file still reads as armed. Only the
        // integer form is safe, and `toBe(10080)` rejects both strings and any
        // relaxation of the floor.
        expect((await workspace()).minimumReleaseAge, `${mode}: gate must not be relaxed`).toBe(
          10080,
        );
      });

      it('exempts the first-party scope and NOTHING else but exact security exemptions', async () => {
        const exclude = (await workspace()).minimumReleaseAgeExclude ?? [];
        expect(exclude.filter((entry) => !EXACT.test(entry))).toEqual(STANDING_EXEMPTIONS);
      });

      it('has withdrawn every Expo / React-Native exemption, by name', async () => {
        const exclude = (await workspace()).minimumReleaseAgeExclude ?? [];
        for (const gone of WITHDRAWN_EXEMPTIONS) {
          expect(exclude, `${mode}: ${gone} must be GATED, not exempt`).not.toContain(gone);
        }
      });

      it('emits no wildcard beyond the first-party scope', async () => {
        // A per-name check cannot see a glob nobody has thought of yet. This one
        // catches any wildcard whatever its spelling — including the
        // community-open `react-native-*` prefix, which was never globbed even
        // under the old model because the whole ecosystem publishes into it.
        const exclude = (await workspace()).minimumReleaseAgeExclude ?? [];
        expect(exclude.filter((entry) => entry.includes('*'))).toEqual(['@galanov-and-co/*']);
      });

      it('resolves peers strictly, with every allowance carrying a retirement note', async () => {
        const ws = await workspace();
        // A fresh resolution fails on an unmet peer; other installs exit 0 on it,
        // which `pnpm peers check` covers (gco-devkit#1558).
        expect(ws.strictPeerDependencies, `${mode}: peers must resolve strictly`).toBe(true);
        const allowances = ws.peerDependencyRules?.allowedVersions ?? {};
        // Every allowance is a suppression and owes a retirement condition
        // (security-scanning.md §6). The conditions are emitted as YAML comments
        // beside each entry, so what is checkable structurally is that the set is
        // the documented one — a new entry is then a deliberate act with a
        // review attached rather than a line added to turn an install green.
        expect(Object.keys(allowances).sort()).toEqual([
          'eslint-plugin-jsx-a11y>eslint',
          'eslint-plugin-react>eslint',
          'openapi-typescript>typescript',
          'react-native-css-interop>tailwindcss',
        ]);
        // None of them is Expo-related, which is the measured claim the whole
        // gating change rests on: the Expo family, fully gated under the split
        // catalogs, is peer-clean. An `expo`/`react-native` selector appearing
        // here would mean that stopped being true.
        for (const selector of Object.keys(allowances)) {
          expect(
            /(^|[>])(expo|@expo\/|react-native($|[>]))/.test(selector),
            `${mode}: ${selector} is Expo-related — the Expo family must need no allowance`,
          ).toBe(false);
        }
      });
    });
  }
});
