/**
 * The verdict paths, the fail-closed paths and the visible skips.
 *
 * `parseMinVersion` and the lockfile lookup are exactly what gco-devkit#191
 * changes, so "it reads the right file" and "it fails closed" are necessary and
 * NOT sufficient: the four verdict paths below — stale override, still-needed
 * override, stale allowance, still-needed allowance — are the point.
 */

import { describe, expect, it } from 'vitest';
import { runCheck } from '../src/check.js';
import { printReport } from '../src/report.js';
import { runArmedRollback } from '../src/rollback.js';
import type { CheckOptions } from '../src/types.js';
import { FakeIo } from './fake-io.js';

const ROOT = '/repo';

/** The six-line justification a regex rewriter would destroy, verbatim. */
const JUSTIFICATION = [
  "  # GHSA-5p4m-2wfm-xmqj (js-yaml prototype pollution, fixed in 4.3.1).",
  "  # orval@8.23.0 depends on js-yaml at the EXACT version 4.3.0. orval@8.24.0",
  "  # moves to 4.3.1 and the catalog range `^8.9.1` already admits it, but 8.24.0",
  "  # is younger than the 7-day `minimumReleaseAge` gate above, so it cannot be",
  "  # resolved yet. js-yaml 4.3.1 itself is mature. Remove once orval 8.24.0",
  "  # passes the maturity gate and is picked up.",
];

const WORKSPACE = [
  'packages:',
  "  - 'mobile/*'",
  '',
  '# Emergency vulnerability overrides (portfolio/rules/frontend/security.md §3).',
  'overrides:',
  ...JUSTIFICATION,
  "  'js-yaml@4.3.0': '4.3.1'",
  '  # minimist reached 1.2.8 through its own parents; kept here to be caught.',
  "  'minimist@1.2.5': '1.2.8'",
  '',
  'strictPeerDependencies: true',
  '',
  'peerDependencyRules:',
  '  allowedVersions:',
  '    # RETIRE: once react-native-css-interop peers tailwindcss 4.',
  "    'react-native-css-interop>tailwindcss': '4'",
  '    # RETIRE: once storybook-addon-x peers react 19.',
  "    'storybook-addon-x>react': '19'",
  '',
].join('\n');

/** A lockfile in which js-yaml is still stuck at 4.3.0 and minimist has moved. */
const LOCKFILE_WITHOUT_OVERRIDES = [
  'lockfileVersion: 11.0',
  'packages:',
  '  js-yaml@4.3.0:',
  '    resolution: {integrity: sha512-aaa}',
  '  minimist@1.2.8:',
  '    resolution: {integrity: sha512-bbb}',
].join('\n');

const OPTIONS: CheckOptions = { apply: false, skipRegistry: true };

/**
 * The resolver a real pnpm would be:
 *  - overrides gone  → the graph falls back to js-yaml 4.3.0 / minimist 1.2.8
 *  - the tailwindcss allowance gone → the peer check fails (still needed)
 *  - the react allowance gone       → resolution succeeds (suppresses nothing)
 */
function pnpmLike(yaml: string, io: FakeIo) {
  if (!yaml.includes('overrides:')) {
    io.seed('pnpm-lock.yaml', LOCKFILE_WITHOUT_OVERRIDES);
    return { ok: true } as const;
  }
  if (!yaml.includes('react-native-css-interop>tailwindcss')) {
    return {
      ok: false,
      stderr:
        'ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies\n' +
        '  unmet peer tailwindcss@~3: found 4.1.18',
    } as const;
  }
  return { ok: true } as const;
}

function makeIo(workspace = WORKSPACE, packageJson = '{"name":"app"}'): FakeIo {
  return new FakeIo(ROOT, pnpmLike)
    .seed('pnpm-workspace.yaml', workspace)
    .seed('package.json', packageJson)
    .seed('pnpm-lock.yaml', 'lockfileVersion: 11.0\npackages:\n  js-yaml@4.3.1:\n');
}

function entriesOf(io: FakeIo, options: CheckOptions = OPTIONS) {
  const outcome = runCheck(ROOT, options, io);
  printReport(outcome.report, io);
  const byKey = new Map(
    outcome.report.sections.flatMap((s) => s.entries.map((e) => [e.key, e] as const)),
  );
  return { outcome, byKey };
}

describe('verdict path (a) — a stale override is reported', () => {
  it('reports minimist STALE and offers it for removal', () => {
    const io = makeIo();
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('minimist@1.2.5')?.verdict).toBe('STALE');
    expect(byKey.get('minimist@1.2.5')?.detail).toContain('suppresses nothing');
    expect(outcome.report.removable.overrides).toContain('minimist@1.2.5');
    expect(outcome.exitCode).toBe(1);
  });
});

describe('verdict path (b) — a still-needed override is left untouched', () => {
  it('reports js-yaml NEEDED and keeps it out of the removable set', () => {
    const io = makeIo();
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml@4.3.0')?.verdict).toBe('NEEDED');
    expect(byKey.get('js-yaml@4.3.0')?.detail).toContain('4.3.0');
    expect(outcome.report.removable.overrides).not.toContain('js-yaml@4.3.0');
  });

  it('reports it at all — the pre-fix tool printed "No overrides found in package.json."', () => {
    const io = makeIo();
    entriesOf(io);
    expect(io.output).not.toContain('No overrides found in package.json.');
    expect(io.output).toContain('js-yaml@4.3.0 (4.3.1)');
  });
});

describe('verdict path (c) — a stale allowedVersions entry is reported', () => {
  it('reports the allowance whose removal still resolves, with strictPeerDependencies true', () => {
    const io = makeIo();
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('storybook-addon-x>react')?.verdict).toBe('STALE');
    expect(outcome.report.removable.allowedVersions).toContain('storybook-addon-x>react');
  });
});

describe('verdict path (d) — a still-needed allowedVersions entry is not reported', () => {
  it('reports the load-bearing allowance NEEDED and keeps it out of the removable set', () => {
    const io = makeIo();
    const { outcome, byKey } = entriesOf(io);

    const entry = byKey.get('react-native-css-interop>tailwindcss');
    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('ERR_PNPM_PEER_DEP_ISSUES');
    expect(outcome.report.removable.allowedVersions).not.toContain(
      'react-native-css-interop>tailwindcss',
    );
  });

  it('scrubs the lockfile before each allowance probe — an up-to-date one skips peer checking', () => {
    const io = makeIo();
    runCheck(ROOT, OPTIONS, io);
    // 1 overrides probe + 2 allowance probes.
    expect(io.resolveCalls).toHaveLength(3);
  });
});

describe('--apply preserves the comments a regex rewriter would destroy', () => {
  it('keeps the six-line justification of the surviving override, verbatim', () => {
    const io = makeIo();
    const outcome = runCheck(ROOT, { apply: true, skipRegistry: true }, io);
    expect(outcome.exitCode).toBe(0);

    const rewritten = io.read('pnpm-workspace.yaml') ?? '';
    for (const line of JUSTIFICATION) {
      expect(rewritten).toContain(line);
    }
    expect(rewritten).toContain("'js-yaml@4.3.0': '4.3.1'");
    expect(rewritten).toContain(
      '# Emergency vulnerability overrides (portfolio/rules/frontend/security.md §3).',
    );
  });

  it('removes the stale override and the stale allowance, and nothing else', () => {
    const io = makeIo();
    runCheck(ROOT, { apply: true, skipRegistry: true }, io);
    const rewritten = io.read('pnpm-workspace.yaml') ?? '';

    expect(rewritten).not.toContain("'minimist@1.2.5'");
    expect(rewritten).not.toContain("'storybook-addon-x>react'");
    expect(rewritten).toContain("'react-native-css-interop>tailwindcss': '4'");
    expect(rewritten).toContain('strictPeerDependencies: true');
  });

  it('leaves no backup files behind', () => {
    const io = makeIo();
    runCheck(ROOT, { apply: true, skipRegistry: true }, io);
    expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
  });
});

describe('the allowedVersions half is visibly skipped when strictPeerDependencies is false', () => {
  const unarmed = WORKSPACE.replace('strictPeerDependencies: true', 'strictPeerDependencies: false');

  it('prints the skip, its reason, and every unjudged entry', () => {
    const io = makeIo(unarmed);
    const { outcome, byKey } = entriesOf(io);

    expect(io.output).toContain('SKIPPED — `strictPeerDependencies: true` is not set');
    expect(io.output).toContain('2 entries were left unjudged');
    expect(byKey.get('react-native-css-interop>tailwindcss')?.verdict).toBe('SKIPPED');
    expect(byKey.get('storybook-addon-x>react')?.verdict).toBe('SKIPPED');
    expect(outcome.report.removable.allowedVersions).toEqual([]);
  });

  it('does not probe the allowances at all — only the overrides probe runs', () => {
    const io = makeIo(unarmed);
    runCheck(ROOT, OPTIONS, io);
    expect(io.resolveCalls).toHaveLength(1);
  });
});

describe('a non-semver override specifier is skipped visibly, not dropped', () => {
  it('names the entry and why it could not be judged', () => {
    const io = makeIo(
      WORKSPACE.replace("'minimist@1.2.5': '1.2.8'", "'minimist@1.2.5': 'link:../vendored'"),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('minimist@1.2.5')?.verdict).toBe('SKIPPED');
    expect(io.output).toContain('the specifier is not a semver range');
    expect(outcome.report.removable.overrides).not.toContain('minimist@1.2.5');
  });
});

describe('fail closed', () => {
  it('exits 2 when pnpm-workspace.yaml is absent', () => {
    const io = new FakeIo(ROOT).seed('package.json', '{"name":"app"}');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors[0]).toContain('pnpm-workspace.yaml not found');
  });

  it('exits 2 when pnpm-workspace.yaml is unreadable', () => {
    const io = makeIo();
    io.unreadable.add('/repo/pnpm-workspace.yaml');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors[0]).toContain('could not be read');
  });

  it('exits 2 when pnpm-workspace.yaml is unparseable', () => {
    const io = makeIo('overrides:\n  - [unclosed\n    nope: : :\n');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toMatch(/unparseable YAML|not a mapping/);
  });

  it('exits 2 when nothing at all could be checked — a vacuous pass is not a pass', () => {
    const io = makeIo('packages:\n  - "mobile/*"\n');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('nothing was checked');
    printReport(outcome.report, io);
    expect(io.output).toContain('no `overrides` key in the file');
  });

  it('exits 2 when the overrides probe fails to resolve', () => {
    const io = new FakeIo(ROOT, () => ({ ok: false, stderr: 'ERR_PNPM_FETCH_401' }))
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', 'lockfileVersion: 11.0\n');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('failed to re-resolve');
  });

  it('restores the workspace file after a failed probe', () => {
    const io = new FakeIo(ROOT, () => ({ ok: false, stderr: 'boom' }))
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', 'lockfileVersion: 11.0\n');
    runCheck(ROOT, OPTIONS, io);
    expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
  });
});

describe('the lockfile is re-discovered after the probe, not frozen before it', () => {
  it('judges an override against a lockfile the probe itself created', () => {
    // Observed live before this guard existed: in a tree with no lockfile yet,
    // every override reported NOT USED and `--apply` deleted all of them.
    const io = new FakeIo(ROOT, pnpmLike)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}');
    const { byKey } = entriesOf(io);
    expect(byKey.get('js-yaml@4.3.0')?.verdict).toBe('NEEDED');
  });

  it('leaves no lockfile behind that the probe created', () => {
    const io = new FakeIo(ROOT, pnpmLike)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}');
    runCheck(ROOT, OPTIONS, io);
    expect(io.read('pnpm-lock.yaml')).toBeUndefined();
  });

  it('fails closed when the probe produces no lockfile at all', () => {
    const io = new FakeIo(ROOT, () => ({ ok: true }))
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('produced no pnpm lockfile');
  });
});

describe('a pnpm block in the root package.json is an error', () => {
  it('reports pnpm.overrides as inert and exits 2', () => {
    const io = makeIo(
      WORKSPACE,
      JSON.stringify({ name: 'app', pnpm: { overrides: { 'js-yaml@4': '4.3.1' } } }),
    );
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('package.json carries `pnpm.overrides`');
  });

  it('reports pnpm.peerDependencyRules as inert and exits 2', () => {
    const io = makeIo(
      WORKSPACE,
      JSON.stringify({
        name: 'app',
        pnpm: { peerDependencyRules: { allowedVersions: { eslint: '10' } } },
      }),
    );
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain(
      'package.json carries `pnpm.peerDependencyRules`',
    );
  });
});

describe('Renovate allowedVersions caps', () => {
  const preset = JSON.stringify({
    packageRules: [
      {
        matchDepTypes: ['pnpm.catalog.mobile'],
        matchPackageNames: ['eslint'],
        allowedVersions: '<10',
      },
      { matchPackageNames: ['@react-native/jest-preset'], allowedVersions: '~0.86' },
    ],
  });

  function renovateIo(): FakeIo {
    const io = makeIo();
    io.seed('configs/renovate/default.json', preset);
    io.versions = {
      eslint: ['9.38.0', '9.39.0'],
      '@react-native/jest-preset': ['0.86.1', '0.86.2', '0.87.0'],
    };
    return io;
  }

  it('reports a cap the registry has outgrown as STALE and a live one as NEEDED', () => {
    const io = renovateIo();
    const { byKey } = entriesOf(io, { apply: false, skipRegistry: false });

    const eslintKey = 'configs/renovate/default.json packageRules[0] eslint [pnpm.catalog.mobile]';
    expect(byKey.get(eslintKey)?.verdict).toBe('STALE');
    expect(
      byKey.get('configs/renovate/default.json packageRules[1] @react-native/jest-preset')?.verdict,
    ).toBe('NEEDED');
  });

  it('never offers a Renovate cap to --apply', () => {
    const io = renovateIo();
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    expect(outcome.report.removable.overrides).not.toContain('eslint');
    expect(outcome.report.removable.allowedVersions).not.toContain('eslint');
  });

  it('exits 2 when a registry lookup fails rather than passing vacuously', () => {
    const io = renovateIo();
    io.registryError = 'getaddrinfo ENOTFOUND registry.npmjs.org';
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('registry lookup for eslint failed');
  });

  it('exits 2 on an unparseable Renovate config', () => {
    const io = makeIo();
    io.seed('renovate.json', '{ nope');
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    expect(outcome.exitCode).toBe(2);
  });

  it('skips the half visibly when no Renovate config is present', () => {
    const io = makeIo();
    const { outcome } = entriesOf(io, { apply: false, skipRegistry: false });
    expect(io.output).toContain('SKIPPED — no Renovate config found');
    expect(outcome.exitCode).toBe(1);
  });

  it('skips a glob match visibly — no single registry lookup answers a pattern', () => {
    const io = makeIo();
    io.seed(
      'renovate.json',
      JSON.stringify({
        packageRules: [{ matchPackageNames: ['@galanov-and-co/**'], allowedVersions: '<2' }],
      }),
    );
    const { byKey } = entriesOf(io, { apply: false, skipRegistry: false });
    expect(byKey.get('renovate.json packageRules[0] @galanov-and-co/**')?.verdict).toBe('SKIPPED');
  });
});

describe('an interrupt during the probe restores the tree instead of leaving it stripped', () => {
  it('puts pnpm-workspace.yaml back, justification comments and all, and removes the backups', () => {
    // Reproduced before the handler existed: a SIGTERM here left the stripped
    // probe copy on disk. The assertions are taken INSIDE the probe window,
    // because the real handler calls process.exit immediately after the
    // rollback — the run never continues past this point in production.
    let strippedDuringProbe: string | undefined;
    let restoredByRollback: string | undefined;
    let backupsAfterRollback: string[] = [];

    const io = new FakeIo(ROOT, (workspaceYaml, fakeIo) => {
      // The FIRST resolve is the overrides probe — the widest window, with the
      // whole `overrides` block stripped. Later calls are allowance probes.
      if (strippedDuringProbe === undefined) {
        strippedDuringProbe = workspaceYaml;
        runArmedRollback(); // exactly what the SIGINT/SIGTERM handler does
        restoredByRollback = fakeIo.read('pnpm-workspace.yaml');
        backupsAfterRollback = [...fakeIo.files.keys()].filter((f) =>
          f.endsWith('.override-check-backup'),
        );
      }
      return { ok: true };
    })
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', 'lockfileVersion: 11.0\n');

    runCheck(ROOT, OPTIONS, io);

    // The window is real: mid-probe the file has neither the entries nor the
    // six-line justification the RETIRE policy requires them to carry.
    expect(strippedDuringProbe).not.toContain("'js-yaml@4.3.0'");
    expect(strippedDuringProbe).not.toContain('GHSA-5p4m-2wfm-xmqj');
    // And the rollback closes it, byte for byte.
    expect(restoredByRollback).toBe(WORKSPACE);
    expect(backupsAfterRollback).toEqual([]);
  });
});

describe('nothing to check is a pass ONLY when every source was read and is empty', () => {
  const EMPTY_WORKSPACE = 'packages:\n  - "mobile/*"\n';
  const NO_CAPS = JSON.stringify({ extends: ['local>galanov-and-co/gco-devkit'] });

  it('passes, and says out loud that it judged nothing, when all three sources are empty', () => {
    // The end state this tool exists to drive projects towards: every
    // suppression retired. Exiting 2 on it trains the team to ignore the job.
    const io = makeIo(EMPTY_WORKSPACE);
    io.seed('renovate.json', NO_CAPS);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    printReport(outcome.report, io);

    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.errors).toEqual([]);
    expect(io.output).toContain('Nothing to check');
    expect(io.output).toContain('is NOT evidence that any suppression was judged');
  });

  it('still exits 2 when a source was SKIPPED rather than empty', () => {
    // No Renovate config: the checker could not look, which is not the same as
    // looking and finding nothing.
    const io = makeIo(EMPTY_WORKSPACE);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('at least one source was skipped');
  });

  it('still exits 2 when --skip-registry left a real cap unjudged', () => {
    const io = makeIo(EMPTY_WORKSPACE);
    io.seed(
      'renovate.json',
      JSON.stringify({
        packageRules: [{ matchPackageNames: ['eslint'], allowedVersions: '<10' }],
      }),
    );
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: true }, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('at least one source was skipped');
  });

  it('still exits 2 when an override exists but no entry could be judged', () => {
    const io = makeIo("overrides:\n  'foo': 'link:../foo'\n");
    io.seed('renovate.json', NO_CAPS);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('at least one source was skipped');
  });
});

describe('a backup left by an uncatchable death is recovered on the next run', () => {
  // SIGKILL and power loss cannot be caught by any handler, so the next run has
  // to be the repair. Before this, the stripped file simply stayed stripped.
  const STRIPPED = 'packages:\n  - "mobile/*"\n';

  it('restores the stripped file from its backup and says exactly what happened', () => {
    const io = makeIo(STRIPPED);
    io.seed('pnpm-workspace.yaml.override-check-backup', WORKSPACE);
    const outcome = runCheck(ROOT, OPTIONS, io);
    printReport(outcome.report, io);

    expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
    expect(io.read('pnpm-workspace.yaml.override-check-backup')).toBeUndefined();
    expect(io.output).toContain('RECOVERED pnpm-workspace.yaml');
    expect(io.output).toContain('RETIRE justification comments');
  });

  it('judges the RECOVERED content, not the stripped file it found', () => {
    const io = makeIo(STRIPPED);
    io.seed('pnpm-workspace.yaml.override-check-backup', WORKSPACE);
    const { byKey } = entriesOf(io);
    expect(byKey.get('js-yaml@4.3.0')?.verdict).toBe('NEEDED');
  });

  it('is idempotent: a backup identical to the file is cleaned up, not "recovered"', () => {
    const io = makeIo();
    io.seed('pnpm-workspace.yaml.override-check-backup', WORKSPACE);
    const outcome = runCheck(ROOT, OPTIONS, io);
    printReport(outcome.report, io);

    expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
    expect(io.read('pnpm-workspace.yaml.override-check-backup')).toBeUndefined();
    expect(io.output).toContain('Removed a leftover pnpm-workspace.yaml.override-check-backup');
    expect(io.output).not.toContain('RECOVERED');
  });

  it('exits 2 rather than guessing when the backup itself cannot be read', () => {
    const io = makeIo(STRIPPED);
    io.seed('pnpm-workspace.yaml.override-check-backup', WORKSPACE);
    io.unreadable.add('/repo/pnpm-workspace.yaml.override-check-backup');
    const outcome = runCheck(ROOT, OPTIONS, io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('could not be read to recover from');
  });
});

describe('--apply leaves no lockfile behind in a tree that had none', () => {
  // `applyCleanup` re-resolves AFTER the run's discard, and a re-resolution in a
  // lockfile-less tree writes one. `gco-check-overrides.yml` hands the working
  // tree to `create-pull-request`, so the survivor was committed into the PR the
  // job opens unattended — a lockfile silently added to a repo that has none.

  /** Real pnpm always writes a lockfile on a successful resolution. */
  function resolveThatWritesALockfile(yaml: string, io: FakeIo) {
    const outcome = pnpmLike(yaml, io);
    if (outcome.ok) io.seed('pnpm-lock.yaml', LOCKFILE_WITHOUT_OVERRIDES);
    return outcome;
  }

  const APPLY: CheckOptions = { apply: true, skipRegistry: true };

  it('removes the stale entry and still leaves no pnpm-lock.yaml', () => {
    const io = new FakeIo(ROOT, resolveThatWritesALockfile)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}');

    const outcome = runCheck(ROOT, APPLY, io);

    expect(outcome.exitCode).toBe(0);
    expect(io.read('pnpm-workspace.yaml')).not.toContain("'minimist@1.2.5'");
    expect(io.read('pnpm-lock.yaml')).toBeUndefined();
    expect(io.read('frontend/pnpm-lock.yaml')).toBeUndefined();
  });

  it('leaves no backup files behind either', () => {
    const io = new FakeIo(ROOT, resolveThatWritesALockfile)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}');
    runCheck(ROOT, APPLY, io);
    expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
  });

  it('KEEPS a lockfile the tree already had, refreshed — that one is part of the change', () => {
    // The mirror case. Removing an override changes resolution, so a lockfile
    // that was already tracked must come back updated, not deleted.
    const io = new FakeIo(ROOT, resolveThatWritesALockfile)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', 'lockfileVersion: 11.0\npackages:\n  stale@0.0.0:\n');

    runCheck(ROOT, APPLY, io);

    expect(io.read('pnpm-lock.yaml')).toBe(LOCKFILE_WITHOUT_OVERRIDES);
  });

  it('does not discard a lockfile the startup recovery just put back', () => {
    // The census must run AFTER the recovery. Ordered the other way, a lockfile
    // the previous run deleted for an allowance probe and never restored is
    // recovered here and then deleted again as "created by this run".
    const recovered = 'lockfileVersion: 11.0\npackages:\n  recovered@1.0.0:\n';
    const io = new FakeIo(ROOT, resolveThatWritesALockfile)
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml.override-check-backup', recovered);

    runCheck(ROOT, OPTIONS, io);

    expect(io.read('pnpm-lock.yaml')).toBe(recovered);
  });
});
