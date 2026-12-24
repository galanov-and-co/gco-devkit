/**
 * `deferred-updates.mjs`: the check that every Renovate approval hold names an open blocking issue that carries the
 * `deferred-update` label, and that no open pull request sits on a deferred update's branch. Each case runs `check`
 * against a fake GitHub reader that answers from a table, as the REST API would.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  approvalRules,
  branchPatterns,
  branchPrefixes,
  check,
  effectivePresetRules,
  escapeValue,
  extendsPreset,
  issueRefs,
  LABEL,
  main,
  PRESET,
  readRepoConfig,
} from './deferred-updates.mjs';

const ORG = 'galanov-and-co';

interface Answer {
  status: number;
  body: unknown;
}

function reader(table: Record<string, Answer>) {
  return (request: string): Promise<Answer> => {
    const key = request.replace(/[?&]per_page=100&page=1$/, '');
    return Promise.resolve(table[key] ?? { status: 404, body: { message: 'Not Found' } });
  };
}

const openIssue = (labels: string[] = [LABEL]): Answer => ({
  status: 200,
  body: { state: 'open', labels: labels.map((name) => ({ name })) },
});

const hold = (description: string, extra: Record<string, unknown> = {}) => ({
  description,
  matchPackageNames: ['stylelint-use-logical'],
  matchUpdateTypes: ['major'],
  dependencyDashboardApproval: true,
  ...extra,
});

const RENOVATE_GATE = {
  description: 'A Renovate major waits for approval.',
  matchManagers: ['custom.regex'],
  matchDepNames: ['renovate'],
  matchUpdateTypes: ['major'],
  dependencyDashboardApproval: true,
};

describe('issueRefs', () => {
  it('reads issue URLs and owner/repo#N in the org, and leaves out other owners and bare repo#N', () => {
    expect(
      issueRefs(
        `Held (${ORG}/gco-devkit#1513), see https://github.com/${ORG}/freerun/issues/270 and csstools/stylelint-use-logical#58; gco-devkit#1884 alone is not enough.`,
        ORG,
      ),
    ).toEqual([`${ORG}/gco-devkit#1513`, `${ORG}/freerun#270`]);
  });
});

describe('approvalRules and effectivePresetRules', () => {
  it('leaves out the major-review and Renovate-major gates and any rule a repository turns off with the same matchers', () => {
    const majors = { description: 'every major for review', matchUpdateTypes: ['major'], dependencyDashboardApproval: true };
    const preset = { packageRules: [hold(`(${ORG}/gco-devkit#1)`), majors, RENOVATE_GATE] };
    const rules = approvalRules(preset);
    expect(rules.map(({ index }) => index)).toEqual([0]);
    const off = { packageRules: [{ ...hold('off here'), dependencyDashboardApproval: false }] };
    expect(effectivePresetRules(rules, off)).toEqual([]);
    expect(effectivePresetRules(rules, { packageRules: [] })).toHaveLength(1);
  });
});

describe('branchPatterns', () => {
  const prefixes = ['shipped-', 'create-gco-app-'];

  it('matches a group branch under a configured prefix, with or without major-', () => {
    const group = branchPatterns({ groupName: 'agent pi pins' }, prefixes)[0]!;
    expect(group.test('renovate/shipped-agent-pi-pins')).toBe(true);
    expect(group.test('renovate/major-agent-pi-pins')).toBe(true);
    expect(group.test('renovate/agent-vendor-pins')).toBe(false);
    expect(group.test('renovate/other-agent-pi-pins')).toBe(false);
  });

  it('uses groupSlug over groupName, and requires major- when the rule holds majors alone', () => {
    const [group] = branchPatterns({ groupName: 'npm non-major dependencies', groupSlug: 'npm-non-major' });
    expect(group!.test('renovate/npm-non-major')).toBe(true);
    const [major] = branchPatterns({ groupName: 'ubuntu runner images', matchUpdateTypes: ['major'] });
    expect(major!.test('renovate/major-ubuntu-runner-images')).toBe(true);
    expect(major!.test('renovate/ubuntu-runner-images')).toBe(false);
  });

  it('matches a package branch under a configured prefix only, never a longer package name', () => {
    const pkg = branchPatterns({ matchPackageNames: ['stylelint-use-logical'] }, prefixes)[0]!;
    expect(pkg.test('renovate/stylelint-use-logical-3.x')).toBe(true);
    expect(pkg.test('renovate/create-gco-app-stylelint-use-logical-3.x')).toBe(true);
    expect(pkg.test('renovate/stylelint-config-standard-41.x')).toBe(false);
    const [react] = branchPatterns({ matchPackageNames: ['react'] }, prefixes);
    expect(react!.test('renovate/react-19.x')).toBe(true);
    expect(react!.test('renovate/eslint-plugin-react')).toBe(false);
    expect(react!.test('renovate/types-react-19.x')).toBe(false);
    expect(branchPatterns({ matchPackageNames: ['@earendil-works/**'] })).toEqual([]);
  });

  it('collects the prefixes the configs set', () => {
    expect(
      branchPrefixes({ packageRules: [{ additionalBranchPrefix: 'shipped-' }] }, { additionalBranchPrefix: 'x-' }),
    ).toEqual(['shipped-', 'x-']);
  });
});

describe('extendsPreset and readRepoConfig', () => {
  it('recognises the preset in its local> and github> forms, at any ref', () => {
    expect(extendsPreset({ extends: [PRESET] })).toBe(true);
    expect(extendsPreset({ extends: ['github>galanov-and-co/gco-devkit//configs/renovate/default#v1'] })).toBe(true);
    expect(extendsPreset({ extends: ['config:recommended'] })).toBe(false);
  });

  const encoded = (text: string): Answer => ({
    status: 200,
    body: { content: Buffer.from(text).toString('base64') },
  });

  it('reads the first config file Renovate would, and undefined when there is none', async () => {
    const get = reader({ [`/repos/${ORG}/a/contents/.github/renovate.json`]: encoded('{"extends":[]}') });
    expect(await readRepoConfig(get, ORG, 'a')).toEqual({ extends: [] });
    expect(await readRepoConfig(reader({}), ORG, 'b')).toBeUndefined();
  });

  it('throws on an unreadable, JSON5 or invalid config rather than dropping the repository', async () => {
    await expect(
      readRepoConfig(reader({ [`/repos/${ORG}/a/contents/renovate.json`]: { status: 500, body: null } }), ORG, 'a'),
    ).rejects.toThrow('a:renovate.json could not be read (HTTP 500)');
    await expect(
      readRepoConfig(reader({ [`/repos/${ORG}/a/contents/renovate.json5`]: encoded('{}') }), ORG, 'a'),
    ).rejects.toThrow('JSON5');
    await expect(
      readRepoConfig(reader({ [`/repos/${ORG}/a/contents/renovate.json`]: encoded('{,') }), ORG, 'a'),
    ).rejects.toThrow('not valid JSON');
  });
});

describe('check', () => {
  const preset = { packageRules: [hold(`Held (${ORG}/gco-devkit#1513).`), RENOVATE_GATE] };

  it('passes a hold whose blocker is open and labelled, with no open pull request on its branch', async () => {
    const result = await check({
      org: ORG,
      presetConfig: preset,
      repos: [{ name: 'freerun', config: { packageRules: [] } }],
      get: reader({
        [`/repos/${ORG}/gco-devkit/issues/1513`]: openIssue(),
        [`/repos/${ORG}/freerun/pulls?state=open`]: {
          status: 200,
          body: [{ number: 1, head: { ref: 'renovate/x', repo: { full_name: `${ORG}/freerun` } } }],
        },
      }),
    });
    expect(result).toEqual({ errors: [], warnings: [], checked: 1 });
  });

  it('names the rule and what is missing: no blocker, closed, unlabelled, a pull request, an open PR', async () => {
    const repoConfig = {
      packageRules: [
        hold('no reference here', { matchPackageNames: ['a'] }),
        hold(`(${ORG}/freerun#2)`, { matchPackageNames: ['b'] }),
        hold(`(${ORG}/freerun#3)`, { matchPackageNames: ['c'] }),
        hold(`(${ORG}/freerun#4)`, { matchPackageNames: ['d'] }),
      ],
    };
    const { errors } = await check({
      org: ORG,
      presetConfig: preset,
      repos: [{ name: 'freerun', config: repoConfig }],
      get: reader({
        [`/repos/${ORG}/gco-devkit/issues/1513`]: openIssue(),
        [`/repos/${ORG}/freerun/issues/2`]: { status: 200, body: { state: 'closed', labels: [{ name: LABEL }] } },
        [`/repos/${ORG}/freerun/issues/3`]: openIssue([]),
        [`/repos/${ORG}/freerun/issues/4`]: { status: 200, body: { state: 'open', labels: [], pull_request: {} } },
        [`/repos/${ORG}/freerun/pulls?state=open`]: {
          status: 200,
          body: [
            { number: 379, head: { ref: 'renovate/stylelint-use-logical-3.x', repo: { full_name: `${ORG}/freerun` } } },
          ],
        },
      }),
    });
    expect(errors).toEqual([
      `freerun:renovate.json packageRules[0] (matchPackageNames=a matchUpdateTypes=major): its description names no blocking issue (an issue URL or ${ORG}/<repo>#<n>).`,
      `freerun:renovate.json packageRules[1] (matchPackageNames=b matchUpdateTypes=major): ${ORG}/freerun#2 is closed, not open.`,
      `freerun:renovate.json packageRules[2] (matchPackageNames=c matchUpdateTypes=major): ${ORG}/freerun#3 does not carry the ${LABEL} label.`,
      `freerun:renovate.json packageRules[3] (matchPackageNames=d matchUpdateTypes=major): ${ORG}/freerun#4 is a pull request, not an issue.`,
      'freerun#379: open pull request on renovate/stylelint-use-logical-3.x, a deferred update (matchPackageNames=stylelint-use-logical matchUpdateTypes=major). If it was approved on the Dependency Dashboard, finish unblocking it: drop the approval rule and close or unlabel its blocking issue. Otherwise retitle it, close it and delete its branch.',
    ]);
  });

  it('leaves out an open pull request from a fork, or one whose head repository is gone, on a held branch', async () => {
    const branch = 'renovate/stylelint-use-logical-3.x';
    const result = await check({
      org: ORG,
      presetConfig: preset,
      repos: [{ name: 'gco-devkit', config: { packageRules: [] } }],
      get: reader({
        [`/repos/${ORG}/gco-devkit/issues/1513`]: openIssue(),
        [`/repos/${ORG}/gco-devkit/pulls?state=open`]: {
          status: 200,
          body: [
            { number: 7, head: { ref: branch, repo: { full_name: 'outsider/gco-devkit' } } },
            { number: 8, head: { ref: branch, repo: null } },
          ],
        },
      }),
    });
    expect(result).toEqual({ errors: [], warnings: [], checked: 1 });
  });

  it('on a pull request run, warns rather than fails on an issue in a repository the token cannot read', async () => {
    const result = await check({
      org: ORG,
      presetConfig: { packageRules: [hold(`(${ORG}/freerun#270)`)] },
      repos: [{ name: 'gco-devkit', config: { packageRules: [] } }],
      get: reader({ [`/repos/${ORG}/gco-devkit/pulls?state=open`]: { status: 200, body: [] } }),
      viewer: 'gco-devkit',
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it('fails on an unreadable issue in the weekly run', async () => {
    const { errors } = await check({
      org: ORG,
      presetConfig: { packageRules: [hold(`(${ORG}/freerun#270)`)] },
      repos: [],
      get: reader({}),
    });
    expect(errors).toEqual([
      `gco-devkit:configs/renovate/default.json packageRules[0] (matchPackageNames=stylelint-use-logical matchUpdateTypes=major): ${ORG}/freerun#270 could not be read (HTTP 404).`,
    ]);
  });
});

describe('escapeValue', () => {
  it('keeps a value on its line', () => {
    expect(escapeValue('a\n::error::b%\r')).toBe('a%0A::error::b%25%0D');
  });
});

describe('main --all', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'deferred-updates-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'configs/renovate'), { recursive: true });
  writeFileSync(
    path.join(root, 'configs/renovate/default.json'),
    JSON.stringify({ packageRules: [hold(`(${ORG}/gco-devkit#1513)`)] }),
  );
  const config = (value: unknown): Answer => ({
    status: 200,
    body: { content: Buffer.from(JSON.stringify(value)).toString('base64') },
  });
  // A full first page that holds an archived repository: the listing must still read page 2.
  const pageOne = Array.from({ length: 100 }, (_, n) => ({
    name: `plain-${String(n).padStart(3, '0')}`,
    archived: n === 50,
  }));

  function table(extra: Record<string, Answer>): Record<string, Answer> {
    return {
      '/installation/repositories': { status: 200, body: { repositories: pageOne } },
      '/installation/repositories?per_page=100&page=2': {
        status: 200,
        body: {
          repositories: [
            { name: 'freerun', archived: false },
            { name: 'old', archived: true },
          ],
        },
      },
      [`/repos/${ORG}/freerun/contents/renovate.json`]: config({ extends: [PRESET] }),
      [`/repos/${ORG}/old/contents/renovate.json`]: config({ extends: [PRESET] }),
      [`/repos/${ORG}/gco-devkit/issues/1513`]: openIssue(),
      [`/repos/${ORG}/freerun/pulls?state=open`]: { status: 200, body: [] },
      ...extra,
    };
  }

  it('reads past the first page of repositories, leaves archived ones out and passes', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const code = await main(['--all'], { ORG }, reader(table({})), root);
    const lines = log.mock.calls.map(([line]) => String(line));
    log.mockRestore();
    expect(lines.at(-1)).toBe('Checked 1 deferred-update rule(s) across 1 repository (freerun): 0 problem(s), 0 warning(s).');
    expect(code).toBe(0);
  });

  it('fails the run when a repository config cannot be read', async () => {
    const get = reader(table({ [`/repos/${ORG}/plain-007/contents/renovate.json`]: { status: 500, body: null } }));
    await expect(main(['--all'], { ORG }, get, root)).rejects.toThrow('plain-007:renovate.json could not be read');
  });

  it('refuses a run with no mode', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    expect(await main([], { ORG }, reader({}), root)).toBe(2);
    log.mockRestore();
  });
});
