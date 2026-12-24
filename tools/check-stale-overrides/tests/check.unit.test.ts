/**
 * The verdict paths, the fail-closed paths and the visible skips.
 *
 * `parseMinVersion` and the lockfile lookup are exactly what gco-devkit#191
 * changes, so "it reads the right file" and "it fails closed" are necessary and
 * NOT sufficient: the four verdict paths below — stale override, still-needed
 * override, stale allowance, still-needed allowance — are the point.
 */

import { readFileSync } from 'node:fs';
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

/**
 * The lockfile the overrides above actually produce: js-yaml forced to 4.3.1 by
 * `'js-yaml@4.3.0': '4.3.1'`, minimist to 1.2.8 by `'minimist@1.2.5': '1.2.8'`.
 *
 * gco-devkit#488 is what makes this a modelled quantity rather than scenery.
 * Before it, nothing read the with-override tree, so this file only had to
 * exist; `makeIo` seeded a one-line stand-in that mentioned js-yaml and not
 * minimist. The cap guard reads it, and under that stand-in minimist was absent
 * with the overrides and present without them — a disagreement the guard is
 * right to refuse to grade, over a tree real pnpm never produces. The fixture
 * is corrected to what `pnpm install --lockfile-only` would write.
 */
const LOCKFILE_WITH_OVERRIDES = [
  'lockfileVersion: 11.0',
  'packages:',
  '  js-yaml@4.3.1:',
  '    resolution: {integrity: sha512-ccc}',
  '  minimist@1.2.8:',
  '    resolution: {integrity: sha512-bbb}',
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
 *  - overrides present → js-yaml 4.3.1 / minimist 1.2.8, the forced versions
 *  - overrides gone  → the graph falls back to js-yaml 4.3.0 / minimist 1.2.8
 *  - the tailwindcss allowance gone → the peer check fails (still needed)
 *  - the react allowance gone       → resolution succeeds (suppresses nothing)
 */
function pnpmLike(yaml: string, io: FakeIo) {
  if (!yaml.includes('overrides:')) {
    io.seed('pnpm-lock.yaml', LOCKFILE_WITHOUT_OVERRIDES);
    return { ok: true, resolutionPerformed: true } as const;
  }
  // A real `pnpm install --lockfile-only` ALWAYS writes a lockfile, including
  // on the baseline pass and including in a tree that had none. Modelling that
  // is what lets the no-lockfile-at-start case below reach a verdict.
  io.seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);
  if (!yaml.includes('react-native-css-interop>tailwindcss')) {
    return {
      ok: false,
      stderr:
        'ERR_PNPM_PEER_DEP_ISSUES  Unmet peer dependencies\n' +
        '  unmet peer tailwindcss@~3: found 4.1.18',
    } as const;
  }
  return { ok: true, resolutionPerformed: true } as const;
}

function makeIo(workspace = WORKSPACE, packageJson = '{"name":"app"}'): FakeIo {
  return new FakeIo(ROOT, pnpmLike)
    .seed('pnpm-workspace.yaml', workspace)
    .seed('package.json', packageJson)
    .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);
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
    // 1 baseline (gco-devkit#488) + 1 overrides probe + 2 allowance probes.
    expect(io.resolveCalls).toHaveLength(4);
    // The baseline is the one that runs over the UNSTRIPPED file; the probe is
    // the one after it. Asserting the argument, not just the count, is what
    // stops a future reorder from passing this test silently.
    expect(io.resolveCalls[0]).toBe(WORKSPACE);
    expect(io.resolveCalls[1]).not.toContain("'js-yaml@4.3.0'");
  });
});

describe('an allowance probe requires evidence of a peer verdict', () => {
  for (const apply of [false, true]) {
    it(`fails closed when pnpm exits 0 without writing a scrubbed lockfile (--apply=${apply})`, () => {
      const io = new FakeIo(ROOT, (yaml, fake) => {
        if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
          return { ok: true, resolutionPerformed: true } as const;
        }
        return pnpmLike(yaml, fake);
      })
        .seed('pnpm-workspace.yaml', WORKSPACE)
        .seed('package.json', '{"name":"app"}')
        .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

      const { outcome, byKey } = entriesOf(io, { apply, skipRegistry: true });

      expect(outcome.exitCode).toBe(2);
      expect(outcome.report.errors.join('\n')).toContain('produced no pnpm lockfile');
      expect(byKey.get('react-native-css-interop>tailwindcss')?.verdict).not.toBe('STALE');
      expect(outcome.report.removable.allowedVersions).toEqual([]);
      expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
      expect(io.read('pnpm-lock.yaml')).toBe(LOCKFILE_WITH_OVERRIDES);
      expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
    });

    it(`fails closed when a no-op writes a lockfile without checking peers (--apply=${apply})`, () => {
      const io = new FakeIo(ROOT, (yaml, fake) => {
        if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
          fake.seed('pnpm-lock.yaml', LOCKFILE_WITHOUT_OVERRIDES);
          return { ok: true, resolutionPerformed: false } as const;
        }
        return pnpmLike(yaml, fake);
      })
        .seed('pnpm-workspace.yaml', WORKSPACE)
        .seed('package.json', '{"name":"app"}')
        .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

      const { outcome, byKey } = entriesOf(io, { apply, skipRegistry: true });

      expect(outcome.exitCode).toBe(2);
      expect(outcome.report.errors.join('\n')).toContain('no evidence that peer resolution ran');
      expect(byKey.get('react-native-css-interop>tailwindcss')?.verdict).not.toBe('STALE');
      expect(outcome.report.removable.allowedVersions).toEqual([]);
      expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
      expect(io.read('pnpm-lock.yaml')).toBe(LOCKFILE_WITH_OVERRIDES);
      expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
    });

    it(`fails closed on a non-peer resolver failure (--apply=${apply})`, () => {
      const io = new FakeIo(ROOT, (yaml, fake) => {
        if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
          return { ok: false, stderr: 'ERR_PNPM_FETCH_401 Unauthorized' } as const;
        }
        return pnpmLike(yaml, fake);
      })
        .seed('pnpm-workspace.yaml', WORKSPACE)
        .seed('package.json', '{"name":"app"}')
        .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

      const { outcome, byKey } = entriesOf(io, { apply, skipRegistry: true });

      expect(outcome.exitCode).toBe(2);
      expect(outcome.report.errors.join('\n')).toContain('no isolated peer failure was proven: ERR_PNPM_FETCH_401\n');
      expect(byKey.get('react-native-css-interop>tailwindcss')?.verdict).not.toBe('NEEDED');
      expect(outcome.report.removable.allowedVersions).toEqual([]);
      expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
      expect(io.read('pnpm-lock.yaml')).toBe(LOCKFILE_WITH_OVERRIDES);
      expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
    });

    it(`fails closed when stdout reports a peer error before stderr reports a fetch error (--apply=${apply})`, () => {
      const io = new FakeIo(ROOT, (yaml, fake) => {
        if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
          return {
            ok: false,
            stderr:
              'ERR_PNPM_PEER_DEP_ISSUES Unmet peer dependencies\n' +
              'ERR_PNPM_FETCH_401 Unauthorized',
          } as const;
        }
        return pnpmLike(yaml, fake);
      })
        .seed('pnpm-workspace.yaml', WORKSPACE)
        .seed('package.json', '{"name":"app"}')
        .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

      const { outcome, byKey } = entriesOf(io, { apply, skipRegistry: true });

      expect(outcome.exitCode).toBe(2);
      expect(outcome.report.errors.join('\n')).toContain('ERR_PNPM_FETCH_401');
      expect(byKey.get('react-native-css-interop>tailwindcss')?.verdict).not.toBe('NEEDED');
      expect(outcome.report.removable.allowedVersions).toEqual([]);
      expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
      expect(io.read('pnpm-lock.yaml')).toBe(LOCKFILE_WITH_OVERRIDES);
      expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
    });
  }

  it("keeps pnpm's whole message when a probe fails on another error, so the package is named (gco-devkit#1372)", () => {
    const tooYoung =
      'Progress: resolved 1355, reused 0, downloaded 0, added 0\n' +
      '[ERR_PNPM_NO_MATURE_MATCHING_VERSION] Version 11.12.0 (released 6 days ago) of @sentry/core does not ' +
      'meet the minimumReleaseAge constraint\n\n' +
      'This error happened while installing the dependencies of lighthouse@13.6.0\n' +
      ' at @sentry/node@11.12.0';
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
        return { ok: false, stderr: tooYoung } as const;
      }
      return pnpmLike(yaml, fake);
    })
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

    const { outcome } = entriesOf(io, { apply: false, skipRegistry: true });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors).toEqual([
      'failed to re-resolve without peer allowance react-native-css-interop>tailwindcss; no isolated peer ' +
        `failure was proven: ERR_PNPM_NO_MATURE_MATCHING_VERSION\n${tooYoung}`,
    ]);
  });

  it('prints the message once when a failed probe carries no error code', () => {
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
        return { ok: false, stderr: 'boom' } as const;
      }
      return pnpmLike(yaml, fake);
    })
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

    const { outcome } = entriesOf(io, { apply: false, skipRegistry: true });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors).toEqual([
      'failed to re-resolve without peer allowance react-native-css-interop>tailwindcss; no isolated peer ' +
        'failure was proven: boom',
    ]);
  });

  it('does not treat an incidental peer code after a registry failure as the cause', () => {
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (yaml.includes('overrides:') && !yaml.includes('react-native-css-interop>tailwindcss')) {
        return {
          ok: false,
          stderr: 'ERR_PNPM_FETCH_401 Unauthorized\nERR_PNPM_PEER_DEP_ISSUES earlier diagnostic',
        } as const;
      }
      return pnpmLike(yaml, fake);
    })
      .seed('pnpm-workspace.yaml', WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', LOCKFILE_WITH_OVERRIDES);

    const { outcome } = entriesOf(io);
    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('ERR_PNPM_FETCH_401');
    expect(outcome.report.removable.allowedVersions).toEqual([]);
    expect(io.read('pnpm-workspace.yaml')).toBe(WORKSPACE);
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

  it('does not probe the allowances at all — only the baseline and the overrides probe run', () => {
    const io = makeIo(unarmed);
    runCheck(ROOT, OPTIONS, io);
    // 1 baseline (gco-devkit#488) + 1 overrides probe, and no allowance probe.
    expect(io.resolveCalls).toHaveLength(2);
    expect(io.resolveCalls[0]).toBe(unarmed);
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

  it('stays in place for the probe, which removes only the entries it judges', () => {
    // A `link:` override pins a local package; removing it re-resolves the registry's release, whose peers may not
    // be the tree's, and the probe then fails closed without grading anything.
    const io = makeIo(
      WORKSPACE.replace("'minimist@1.2.5': '1.2.8'", "'minimist@1.2.5': 'link:../vendored'"),
    );
    runCheck(ROOT, OPTIONS, io);
    const probed = io.resolveCalls[1] ?? '';
    expect(probed).toContain("'minimist@1.2.5': 'link:../vendored'");
    expect(probed).not.toContain('js-yaml@4.3.0');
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
    const io = new FakeIo(ROOT, () => ({ ok: true, resolutionPerformed: true }))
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
      // The overrides probe is the widest window — the whole `overrides` block
      // is gone. Keyed on THAT, not on being the first call: since
      // gco-devkit#488 the first resolve is the baseline, which runs over the
      // untouched file and would make every assertion below vacuous.
      if (strippedDuringProbe === undefined && !workspaceYaml.includes('overrides:')) {
        strippedDuringProbe = workspaceYaml;
        runArmedRollback(); // exactly what the SIGINT/SIGTERM handler does
        restoredByRollback = fakeIo.read('pnpm-workspace.yaml');
        backupsAfterRollback = [...fakeIo.files.keys()].filter((f) =>
          f.endsWith('.override-check-backup'),
        );
      }
      return { ok: true, resolutionPerformed: true };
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

// ---------------------------------------------------------------------------
// gco-devkit#342 — an override is graded on the edges its selector reaches
// ---------------------------------------------------------------------------

/**
 * The tree the ticket was reported against, reduced to what decides the
 * verdicts and reproduced faithfully by a real `pnpm install` in
 * `scratch/fixture`.
 *
 * `js-yaml` resolves twice and NEITHER resolution is 4.3.0:
 *
 *   @istanbuljs/load-nyc-config@1.1.0  declares ^3.13.1  → 3.15.2
 *   the app                            declares ^4.3.2   → 4.3.2
 *
 * With a 4.3.1 floor, 3.15.2 is below it — and 3.15.2 is the version every
 * pre-fix verdict in this file's sibling cells was justified by, whatever the
 * key said.
 */
const TICKET_LOCKFILE = [
  'lockfileVersion: 9.0',
  'packages:',
  '  js-yaml@3.15.2:',
  '    resolution: {integrity: sha512-aaa}',
  '  js-yaml@4.3.2:',
  '    resolution: {integrity: sha512-bbb}',
].join('\n');

/** The same tree after the low edge is gone: every resolution is above the floor. */
const LOCKFILE_ALL_ABOVE_FLOOR = [
  'lockfileVersion: 9.0',
  'packages:',
  '  js-yaml@4.3.2:',
  '    resolution: {integrity: sha512-bbb}',
].join('\n');

const NO_JS_YAML_LOCKFILE = ['lockfileVersion: 9.0', 'packages:', '  argparse@2.0.1:'].join('\n');

/** One override, one key, one lockfile — the smallest thing that renders a cell. */
function gradeKey(key: string, lockfile = TICKET_LOCKFILE, specifier = '4.3.1') {
  const workspace = [
    'packages:',
    "  - 'packages/*'",
    '',
    'overrides:',
    '  # RETIRE: once the advisory edge is gone.',
    `  '${key}': '${specifier}'`,
    '',
  ].join('\n');

  const io = new FakeIo(ROOT, (yaml, fake) => {
    if (!yaml.includes('overrides:')) fake.seed('pnpm-lock.yaml', lockfile);
    return { ok: true, resolutionPerformed: true } as const;
  })
    .seed('pnpm-workspace.yaml', workspace)
    .seed('package.json', '{"name":"app"}')
    .seed('pnpm-lock.yaml', lockfile);

  const outcome = runCheck(ROOT, OPTIONS, io);
  printReport(outcome.report, io);
  const entry = outcome.report.sections[0]?.entries[0];
  return { outcome, entry, io, section: outcome.report.sections[0] };
}

describe('gco-devkit#342 — the reported cell: a version-keyed override is no longer vouched for', () => {
  it('reports SKIPPED, not NEEDED, when the only version below the floor is outside the key range', () => {
    // The ticket verbatim: `'js-yaml@4.3.0': '4.3.1'` reported
    // "NEEDED — without the override js-yaml resolves 3.15.1 < 4.3.1", on
    // evidence about @istanbuljs/load-nyc-config's js-yaml 3.x — an edge a
    // 4.3.0-keyed override cannot reach.
    const { entry } = gradeKey('js-yaml@4.3.0');

    expect(entry?.verdict).toBe('SKIPPED');
    expect(entry?.detail).toContain('undecidable from the lockfile');
    expect(entry?.detail).toContain('4.3.0');
  });

  it('says why in words that name the mechanism, not just the verdict', () => {
    const { entry } = gradeKey('js-yaml@4.3.0');

    expect(entry?.detail).toContain("DECLARED range");
    expect(entry?.detail).toContain('3.15.2');
  });

  it('never offers the undecided entry to --apply', () => {
    const { outcome } = gradeKey('js-yaml@4.3.0');

    expect(outcome.report.removable.overrides).toEqual([]);
  });
});

describe('gco-devkit#342 — the destructive cell: a `>` inside a range is not a parent delimiter', () => {
  it('reports NEEDED for a key whose range contains `>` and covers the low edge', () => {
    // `js-yaml@>=3.0.0` parsed to the package name `=3.0.0`, which resolves
    // nothing, so the tool reported NOT USED and `--apply` deleted a live CVE
    // floor from pnpm-workspace.yaml, justification comment and all.
    const { entry } = gradeKey('js-yaml@>=3.0.0');

    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('3.15.2');
  });

  it('keeps it out of the removable set, so --apply cannot delete it', () => {
    const { outcome } = gradeKey('js-yaml@>=3.0.0');

    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('never lets ANY key whose range contains `>` reach NOT USED or removal', () => {
    for (const key of ['js-yaml@>=3.0.0', 'js-yaml@>=4.3.2', 'js-yaml@>=4.0.0 <4.3.1', 'js-yaml@>4']) {
      const { entry, outcome } = gradeKey(key);
      expect({ key, verdict: entry?.verdict }).not.toEqual({ key, verdict: 'NOT USED' });
      expect({ key, removable: outcome.report.removable.overrides }).toEqual({
        key,
        removable: [],
      });
    }
  });
});

describe('gco-devkit#342 — arm 1: NEEDED only for a version inside the key range', () => {
  it('fires when the low resolution is inside the key range', () => {
    const { entry } = gradeKey('js-yaml@^3.13.1');

    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('3.15.2');
    expect(entry?.detail).toContain('^3.13.1');
  });

  it('cites only the versions inside the range, never one outside it', () => {
    const { entry } = gradeKey('js-yaml@^3.13.1');

    // 4.3.2 is a resolution of the same name and must not appear as the reason.
    expect(entry?.detail).toContain('resolves 3.15.2 inside the key range');
  });

  it('fires for a bare key, which pnpm matches against every edge of the name', () => {
    const { entry, outcome } = gradeKey('js-yaml');

    expect(entry?.verdict).toBe('NEEDED');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('does NOT fire when the key range covers only versions at or above the floor', () => {
    // pnpm DOES fire this one — on the 4.3.2 edge, as a downgrade to 4.3.1 —
    // but firing is not the question. Nothing it reaches is below the floor,
    // and whether it reaches the 3.15.2 edge is the undecidable part.
    const { entry } = gradeKey('js-yaml@^4.0.0');

    expect(entry?.verdict).toBe('SKIPPED');
  });

  it('does NOT fire on the reviewer discriminator, where pnpm fires but the lockfile cannot show it', () => {
    // `js-yaml@3.14.0` fires in real pnpm: ^3.13.1 intersects 3.14.0. No
    // resolution equals 3.14.0, so the lockfile cannot show it and the honest
    // answer is SKIPPED — over-cautious, and never a deletion.
    const { entry, outcome } = gradeKey('js-yaml@3.14.0');

    expect(entry?.verdict).toBe('SKIPPED');
    expect(outcome.report.removable.overrides).toEqual([]);
  });
});

describe('gco-devkit#342 — arm 2 and NOT USED do not depend on the key', () => {
  it('reports STALE when every resolution is at or above the floor, whatever the key selects', () => {
    for (const key of ['js-yaml', 'js-yaml@4.3.0', 'js-yaml@latest', 'js-yaml@', 'orval@8>js-yaml']) {
      const { entry, outcome } = gradeKey(key, LOCKFILE_ALL_ABOVE_FLOOR);
      expect({ key, verdict: entry?.verdict }).toEqual({ key, verdict: 'STALE' });
      expect(outcome.report.removable.overrides).toEqual([key]);
    }
  });

  it('reports NOT USED when the name resolves nowhere at all, whatever the key selects', () => {
    for (const key of ['js-yaml', 'js-yaml@4.3.0', 'js-yaml@>=3.0.0', 'orval@8>js-yaml']) {
      const { entry, outcome } = gradeKey(key, NO_JS_YAML_LOCKFILE);
      expect({ key, verdict: entry?.verdict }).toEqual({ key, verdict: 'NOT USED' });
      expect(outcome.report.removable.overrides).toEqual([key]);
    }
  });
});

describe('gco-devkit#342 — keys whose matching this tool does not claim to decide', () => {
  it('skips a convergence key, naming the form', () => {
    const { entry } = gradeKey('js-yaml@');

    expect(entry?.verdict).toBe('SKIPPED');
    expect(entry?.detail).toContain('convergence');
  });

  it('skips a key range that is not semver, naming the string-equality arm', () => {
    // pnpm's isIntersectingRange falls back to string equality against the
    // dependent's declared specifier, which the lockfile does not record.
    for (const key of ['js-yaml@latest', 'js-yaml@npm:@scoped/js-yaml@4.3.1']) {
      const { entry, outcome } = gradeKey(key);
      expect({ key, verdict: entry?.verdict }).toEqual({ key, verdict: 'SKIPPED' });
      expect(entry?.detail).toContain('string equality');
      expect(outcome.report.removable.overrides).toEqual([]);
    }
  });

  it('skips a parent-scoped key, naming the parent', () => {
    const { entry } = gradeKey('orval@8.23.0>js-yaml');

    expect(entry?.verdict).toBe('SKIPPED');
    expect(entry?.detail).toContain('orval');
  });

  it('skips a malformed key instead of turning it into a name that matches nothing', () => {
    for (const key of ['>js-yaml', 'orval>']) {
      const { entry, outcome } = gradeKey(key);
      expect({ key, verdict: entry?.verdict }).toEqual({ key, verdict: 'SKIPPED' });
      expect(entry?.detail).toContain('cannot be parsed');
      expect(outcome.report.removable.overrides).toEqual([]);
    }
  });
});

describe('gco-devkit#342 — `checked` is "an entry reached a verdict", not "the probe ran"', () => {
  it('leaves the section unchecked when every entry was skipped AFTER the probe', () => {
    const { section } = gradeKey('js-yaml@4.3.0');

    expect(section?.checked).toBe(false);
    expect(section?.empty).not.toBe(true);
  });

  it('exits 2 on an all-skipped run whose Renovate half was not read', () => {
    // Before this change `checkOverrides` returned a constant `checked: true`
    // once the probe had run, which was accidentally right while every skip
    // happened BEFORE the probe. The undecidable skip is decided after it.
    // `gradeKey` seeds no Renovate config, so a source went unread: that, not
    // the undecidable entry, is what keeps this run at 2 since gco-devkit#1545.
    const { outcome } = gradeKey('js-yaml@4.3.0');

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('nothing was checked');
  });

  it('marks the section checked, and does not exit 2, as soon as ONE entry is decided', () => {
    const workspace = [
      'packages:',
      "  - 'packages/*'",
      '',
      'overrides:',
      "  'js-yaml@4.3.0': '4.3.1'",
      "  'js-yaml@>=3.0.0': '4.3.1'",
      '',
    ].join('\n');
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (!yaml.includes('overrides:')) fake.seed('pnpm-lock.yaml', TICKET_LOCKFILE);
      return { ok: true, resolutionPerformed: true } as const;
    })
      .seed('pnpm-workspace.yaml', workspace)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', TICKET_LOCKFILE);

    const outcome = runCheck(ROOT, OPTIONS, io);

    expect(outcome.report.sections[0]?.checked).toBe(true);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.errors).toEqual([]);
  });

  it('still exits 1 on a mixed run that found something removable', () => {
    const workspace = [
      'packages:',
      "  - 'packages/*'",
      '',
      'overrides:',
      "  'js-yaml@4.3.0': '4.3.1'",
      "  'minimist@1.2.5': '1.2.8'",
      '',
    ].join('\n');
    const lockfile = `${TICKET_LOCKFILE}\n  minimist@1.2.8:\n`;
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (!yaml.includes('overrides:')) fake.seed('pnpm-lock.yaml', lockfile);
      return { ok: true, resolutionPerformed: true } as const;
    })
      .seed('pnpm-workspace.yaml', workspace)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', lockfile);

    const outcome = runCheck(ROOT, OPTIONS, io);

    expect(outcome.exitCode).toBe(1);
    expect(outcome.report.removable.overrides).toEqual(['minimist@1.2.5']);
  });
});

// ---------------------------------------------------------------------------
// Review of #484 — the lockfile does not always answer in versions
// ---------------------------------------------------------------------------

/**
 * These lockfiles are not hand-written. Each is the verbatim output of a real
 * `pnpm install --lockfile-only` (pnpm 11.15.1) run against a two-package
 * workspace with NO overrides — which is exactly the probe lockfile the tool
 * grades against — and is committed beside this file so the provenance of the
 * shape survives the test.
 */
function fixtureLock(name: string): string {
  return readFileSync(new URL(`fixtures/${name}.probe-lock.yaml`, import.meta.url), 'utf8');
}

describe('a name resolved by git, tarball or file: is not an unused name', () => {
  /**
   * `packages/app` declares `"js-yaml": "github:nodeca/js-yaml#4.1.0"`. The
   * probe lockfile keys it
   * `js-yaml@https://codeload.github.com/nodeca/js-yaml/tar.gz/<sha>` and
   * carries no version in the key, so the version scan finds nothing and every
   * key — bare included — read as NOT USED and was deleted by `--apply`.
   *
   * The override is load-bearing: measured with it in place, `js-yaml`
   * resolves to registry 4.3.1; with it removed, the tree falls back to the git
   * tarball at 4.1.0.
   */
  it('skips a bare key whose only resolution is a git tarball, instead of calling it unused', () => {
    const { entry, outcome } = gradeKey('js-yaml', fixtureLock('git-dep'));

    expect(entry?.verdict).toBe('SKIPPED');
    expect(entry?.verdict).not.toBe('NOT USED');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('names the reference, so the reader can see what it has to judge by hand', () => {
    const { entry } = gradeKey('js-yaml', fixtureLock('git-dep'));

    expect(entry?.detail).toContain('codeload.github.com');
    expect(entry?.detail).toContain('no version');
  });

  it('skips a version-keyed selector over the same tree', () => {
    const { entry, outcome } = gradeKey('js-yaml@^4', fixtureLock('git-dep'));

    expect(entry?.verdict).toBe('SKIPPED');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('withholds STALE too, not only NOT USED, when a reference is present', () => {
    // A tree resolving 4.3.2 (at or above the floor) AND a git reference: the
    // STALE arm reads "everything is above the floor", but the reference could
    // be anything at all. It is not a removable verdict any more.
    const lock = `${fixtureLock('git-dep')}\n  js-yaml@4.3.2:\n    resolution: {integrity: sha512-bbb}\n`;
    const { entry, outcome } = gradeKey('js-yaml', lock);

    expect(entry?.verdict).toBe('SKIPPED');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('still reports NEEDED when a gradeable version proves the override fires', () => {
    // A reference withholds the two REMOVABLE arms. It does not withhold
    // NEEDED: 3.15.2 sits inside the key range and below the floor, which
    // proves the override fires on that edge whatever the git edge does.
    const lock = fixtureLock('two-edges').replace(
      '  js-yaml@4.3.2:',
      '  js-yaml@https://codeload.github.com/nodeca/js-yaml/tar.gz/deadbeef:\n    resolution: {gitHosted: true}\n  js-yaml@4.3.2:',
    );
    const { entry, outcome } = gradeKey('js-yaml@^3.13.1', lock);

    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('3.15.2');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('keeps NOT USED for a name that genuinely resolves to nothing at all', () => {
    // The control: the same fixture, a name no line mentions. Without this the
    // test above passes for a tool that never says NOT USED.
    const { entry, outcome } = gradeKey('minimist', fixtureLock('git-dep'), '1.2.8');

    expect(entry?.verdict).toBe('NOT USED');
    expect(outcome.report.removable.overrides).toEqual(['minimist']);
  });

  it('does not mistake an `overrides:` block line for a resolution', () => {
    // A lockfile's own `overrides:` block holds `js-yaml@^4: 4.3.1`, which
    // starts with `js-yaml@` and is not a resolution. A probe lockfile has none
    // — the probe strips them — but the reader must not depend on that.
    const lock = ['lockfileVersion: 9.0', 'overrides:', '  js-yaml@^4: 4.3.1', 'packages:'].join('\n');
    const { entry, outcome } = gradeKey('js-yaml', lock);

    expect(entry?.verdict).toBe('NOT USED');
    expect(outcome.report.removable.overrides).toEqual(['js-yaml']);
  });
});

describe('the pnpm-generated fixtures grade as the enumeration says', () => {
  it('row 3, the ticket cell, over a real probe lockfile', () => {
    const { entry, outcome } = gradeKey('js-yaml@4.3.0', fixtureLock('two-edges'));

    expect(entry?.verdict).toBe('SKIPPED');
    expect(entry?.detail).toContain('3.15.2');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 4, the discriminator, over a real probe lockfile', () => {
    const { entry } = gradeKey('js-yaml@3.14.0', fixtureLock('two-edges'));

    expect(entry?.verdict).toBe('SKIPPED');
  });

  it('row 6, the deletion case, over a real probe lockfile', () => {
    const { entry, outcome } = gradeKey('js-yaml@>=3.0.0', fixtureLock('two-edges'));

    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('3.15.2');
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it("row 12, gco-iam's scoped version-keyed shape, over a real probe lockfile", () => {
    // The lockfile quotes a scoped key — `'@opentelemetry/core@2.6.1':` — and
    // suffixes it with a peer context in `snapshots:`. Both are read.
    const { entry } = gradeKey('@opentelemetry/core@2', fixtureLock('otel-scoped'), '^2.8.0');

    expect(entry?.verdict).toBe('NEEDED');
    expect(entry?.detail).toContain('2.6.1 inside the key range 2');
  });
});

describe('the vacuous-pass error names the remedy', () => {
  it('tells the reader what to do rather than only that it could not judge', () => {
    const { outcome } = gradeKey('js-yaml@4.3.0', fixtureLock('two-edges'));
    const error = outcome.report.errors.join('\n');

    expect(outcome.exitCode).toBe(2);
    expect(error).toContain('retire or keep each suppression by hand');
    expect(error).toContain('has not told you the entries are still needed');
  });
});

describe('#484 cycle 2 — a `file:` resolution, and a reference named once', () => {
  /**
   * `packages/app` declares `"js-yaml": "file:../../vendor/js-yaml"`. The probe
   * lockfile keys it `js-yaml@file:vendor/js-yaml` — no version — under both
   * `packages:` and `snapshots:`, the second with an inline-map tail (`: {}`)
   * because the vendored package has no dependencies.
   *
   * Without `file:` in the reference class this grades as NOT USED and is
   * removable: measured, dropping it leaves the rest of the suite green.
   */
  it('skips a name whose only resolution is a `file:` directory', () => {
    const { entry, outcome } = gradeKey('js-yaml', fixtureLock('file-dep'));

    expect(entry?.verdict).toBe('SKIPPED');
    expect(outcome.report.removable.overrides).toEqual([]);
    expect(entry?.detail).toContain('file:vendor/js-yaml');
  });

  it('names that reference once, not once per lockfile section', () => {
    // `packages:` gives `file:vendor/js-yaml:` and `snapshots:` gives
    // `file:vendor/js-yaml: {}`. Trimming only the bare colon left two strings
    // in the set and printed
    // `(file:vendor/js-yaml, file:vendor/js-yaml: {})`.
    const { entry } = gradeKey('js-yaml', fixtureLock('file-dep'));
    const detail = entry?.detail ?? '';

    expect(detail.split('file:vendor/js-yaml')).toHaveLength(2);
    expect(detail).not.toContain('{}');
  });

  it('leaves a `https://` reference its own colon while trimming the key one', () => {
    const { entry } = gradeKey('js-yaml', fixtureLock('git-dep'));
    const detail = entry?.detail ?? '';

    expect(detail).toContain('(https://codeload.github.com/');
    expect(detail.split('https://codeload.github.com/')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// gco-devkit#488 — an override value is not always a floor
// ---------------------------------------------------------------------------

/**
 * The cap guard needs the two lockfiles to DISAGREE, which is the one thing the
 * suite above never builds: `makeIo`'s seeded lockfile and `pnpmLike`'s
 * override-free one differ only in js-yaml's patch digit. Everything below
 * drives a resolver whose with-override answer and without-override answer are
 * chosen per test, because the guard turns on the DIRECTION between them.
 */

/** A minimal pnpm-workspace.yaml carrying exactly one override. */
function capWorkspace(key: string, value: string): string {
  return [
    'packages:',
    "  - 'app'",
    'overrides:',
    '  # RETIRE: when the upstream fix lands.',
    `  '${key}': '${value}'`,
    '',
  ].join('\n');
}

/** A lockfile resolving exactly the given `name@reference` keys. */
function lockOf(...keys: string[]): string {
  return ['lockfileVersion: 11.0', 'packages:', ...keys.map((k) => `  ${k}:`)].join('\n');
}

/** Whether `yaml` still holds a judged override: an `overrides` entry the probe removes (a `link:` or `catalog:` one it keeps). */
function holdsJudgedOverride(yaml: string): boolean {
  const block = /^overrides:\n((?: {2}.*(?:\n|$))*)/m.exec(yaml)?.[1] ?? '';
  return block.split('\n').some((line) => /^ {2}'[^']+': '(?!link:|catalog:)/.test(line));
}

/**
 * An `Io` whose resolver answers differently with and without the overrides.
 * `withOverrides` is what the baseline resolution sees; `withoutOverrides` is
 * what the probe sees.
 */
function capIo(workspace: string, withOverrides: string, withoutOverrides: string): FakeIo {
  return new FakeIo(ROOT, (yaml, io) => {
    io.seed('pnpm-lock.yaml', holdsJudgedOverride(yaml) ? withOverrides : withoutOverrides);
    return { ok: true, resolutionPerformed: true };
  })
    .seed('pnpm-workspace.yaml', workspace)
    .seed('package.json', '{"name":"app"}')
    .seed('pnpm-lock.yaml', withOverrides);
}

describe('gco-devkit#488 — a cap or hold-down override is never offered to --apply', () => {
  const HELD_DOWN =
    'held down, not held up — with the override js-yaml resolves 3.15.2; without it, 4.3.2. ' +
    'An override that LOWERS what a name resolves to is a cap or hold-down, not a floor, so it ' +
    'is neither unused nor stale; retire it by the condition in its comment';

  it('row 1 — a cap (`<4`) is SKIPPED, not STALE, and is not removable', () => {
    const io = capIo(
      capWorkspace('js-yaml', '<4'),
      lockOf('js-yaml@3.15.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(HELD_DOWN);
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 2 — a hold-down pin (`4.1.0`) is SKIPPED, not STALE', () => {
    const io = capIo(
      capWorkspace('js-yaml', '4.1.0'),
      lockOf('js-yaml@4.1.0'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'held down, not held up — with the override js-yaml resolves 4.1.0; without it, 4.3.2. ' +
        'An override that LOWERS what a name resolves to is a cap or hold-down, not a floor, so ' +
        'it is neither unused nor stale; retire it by the condition in its comment',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 2a — an opaque `parent>child` cap is guarded too; on 3.0.0 it was STALE and removable', () => {
    const io = capIo(
      capWorkspace('app>js-yaml', '<4'),
      lockOf('js-yaml@3.15.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('app>js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('app>js-yaml')?.detail).toBe(HELD_DOWN);
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 2b — a cap beside an UNCAPPED edge of the same name: `some`, never `every`', () => {
    // The mutant this kills: `every` asks whether EVERY baseline version is
    // below something in the probe. 4.3.2 is below nothing, so `every` is
    // false, the guard never fires, and the live cap is offered to `--apply`.
    const io = capIo(
      capWorkspace('js-yaml@^3', '<4'),
      lockOf('js-yaml@3.15.2', 'js-yaml@4.3.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml@^3')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml@^3')?.detail).toBe(
      'held down, not held up — with the override js-yaml resolves 3.15.2, 4.3.2; without it, ' +
        '4.3.2. An override that LOWERS what a name resolves to is a cap or hold-down, not a ' +
        'floor, so it is neither unused nor stale; retire it by the condition in its comment',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('reads EVERY baseline lockfile — a cap visible only in frontend/pnpm-lock.yaml', () => {
    // `lockCandidates` is [pnpm-lock.yaml, frontend/pnpm-lock.yaml], and the
    // baseline must be collected from all of them. The mutant this kills is
    // `baselinePresent.map(readFile)` → `[readFile(baselinePresent[0])]`:
    // reading the root lockfile alone, the held-down 3.15.2 is invisible, the
    // guard is false, and the cap in the frontend tree is offered to `--apply`.
    const workspace = capWorkspace('js-yaml', '<4');
    const io = new FakeIo(ROOT, (yaml, fake) => {
      const withOverrides = yaml.includes('overrides:');
      fake.seed('pnpm-lock.yaml', lockOf('js-yaml@4.3.2'));
      fake.seed(
        'frontend/pnpm-lock.yaml',
        lockOf(withOverrides ? 'js-yaml@3.15.2' : 'js-yaml@4.3.2'),
      );
      return { ok: true, resolutionPerformed: true };
    })
      .seed('pnpm-workspace.yaml', workspace)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', lockOf('js-yaml@4.3.2'))
      .seed('frontend/pnpm-lock.yaml', lockOf('js-yaml@3.15.2'));
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'held down, not held up — with the override js-yaml resolves 3.15.2, 4.3.2; without it, ' +
        '4.3.2. An override that LOWERS what a name resolves to is a cap or hold-down, not a ' +
        'floor, so it is neither unused nor stale; retire it by the condition in its comment',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 1 — `--apply` leaves the cap and its RETIRE comment byte for byte', () => {
    const workspace = capWorkspace('js-yaml', '<4');
    const io = capIo(workspace, lockOf('js-yaml@3.15.2'), lockOf('js-yaml@4.3.2'));
    runCheck(ROOT, { apply: true, skipRegistry: true }, io);

    expect(io.read('pnpm-workspace.yaml')).toBe(workspace);
  });
});

describe('gco-devkit#488 — the cells the guard deliberately leaves alone', () => {
  it('row 4 — an override equal to the natural resolution stays STALE and removable', () => {
    const io = capIo(
      capWorkspace('js-yaml', '4.3.2'),
      lockOf('js-yaml@4.3.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('STALE');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'without the override js-yaml resolves 4.3.2, all >= 4.3.2 — it suppresses nothing',
    );
    expect(outcome.report.removable.overrides).toEqual(['js-yaml']);
  });

  it('row 5 — a name absent from both lockfiles stays NOT USED and removable', () => {
    const io = capIo(
      capWorkspace('minimist', '1.2.8'),
      lockOf('js-yaml@4.3.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('minimist')?.verdict).toBe('NOT USED');
    expect(byKey.get('minimist')?.detail).toBe(
      'no dependency resolves minimist — the override reaches nothing',
    );
    expect(outcome.report.removable.overrides).toEqual(['minimist']);
  });

  it('row 12b — a NON-BINDING cap (`<5` over a tree at 4.3.2) stays STALE and removable', () => {
    // Recorded choice, not an oversight: the two lockfiles agree, so this tool
    // has no evidence the cap is holding anything down. Exact per-key grading
    // is galanov-and-co/gco-devkit#490.
    const io = capIo(
      capWorkspace('js-yaml', '<5'),
      lockOf('js-yaml@4.3.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('STALE');
    expect(outcome.report.removable.overrides).toEqual(['js-yaml']);
  });

  it('row 3 — a floor override with something below the floor stays NEEDED', () => {
    const io = capIo(
      capWorkspace('js-yaml', '4.3.2'),
      lockOf('js-yaml@4.3.2'),
      lockOf('js-yaml@3.15.2'),
    );
    const { byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('NEEDED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'without the override js-yaml resolves 3.15.2 < 4.3.2 (all: 3.15.2)',
    );
  });
});

describe('gco-devkit#488 — the two lockfiles disagree about whether the name is there', () => {
  it('row 6 — resolved WITH the overrides and nowhere without them is not "unused"', () => {
    const io = capIo(capWorkspace('js-yaml', '4.3.2'), lockOf('js-yaml@4.3.2'), lockOf('other@1.0.0'));
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'with the override js-yaml resolves 4.3.2, and without it nothing resolves js-yaml at ' +
        'all — the two lockfiles disagree about whether the name is in the tree, so it cannot ' +
        'be called unused',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 7 — resolved without the overrides and nowhere with them names no cause it has not shown', () => {
    const io = capIo(capWorkspace('js-yaml', '4.3.2'), lockOf('other@1.0.0'), lockOf('js-yaml@4.3.2'));
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'with the overrides in place nothing resolves js-yaml, and without them js-yaml resolves ' +
        '4.3.2 — the two lockfiles disagree about whether the name is in the tree, so neither ' +
        'removable verdict is available (see the README on cross-override masking)',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('attributes the disagreement to nothing — the evidence names no culprit', () => {
    // The detail holds two whole-tree resolutions and no attribution, so it
    // must not say which override moved the name. Asserted directly, because
    // the sentence it used to carry read as established fact.
    const io = capIo(capWorkspace('js-yaml', '4.3.2'), lockOf('other@1.0.0'), lockOf('js-yaml@4.3.2'));
    const { byKey } = entriesOf(io);
    const detail = byKey.get('js-yaml')?.detail ?? '';

    expect(detail).not.toContain('another override');
    expect(detail).not.toContain('cannot remove its own name');
  });

  it('row 9 — a probe-side reference wins over the guard, and the guard never masks it', () => {
    // Both withholdings apply here: the probe resolves js-yaml to a git tarball
    // AND the baseline resolves it lower than the probe does. The `gradeable`
    // limb runs first, so the reader is told about the reference — the thing
    // that stopped the removable arms being asked at all.
    //
    // This is the mutant `if (gradeable && withheld !== null` →
    // `if (withheld !== null`: without `gradeable` the guard answers first and
    // the reference disappears from the report.
    const io = capIo(
      capWorkspace('js-yaml', '4.3.2'),
      lockOf('js-yaml@3.15.2'),
      lockOf('js-yaml@4.3.2', 'js-yaml@https://codeload.github.com/nodeca/js-yaml/tar.gz/refs'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'undecidable from the lockfile — js-yaml resolves to a reference the lockfile records no ' +
        'version for (https://codeload.github.com/nodeca/js-yaml/tar.gz/refs), alongside 4.3.2, ' +
        'so there is nothing to compare against the floor and an override redirecting it would ' +
        'be live; neither vouched for nor offered for removal',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });

  it('row 8 — a baseline reference with no version withholds both removable arms', () => {
    const io = capIo(
      capWorkspace('js-yaml', '4.3.2'),
      lockOf('js-yaml@file:vendor/js-yaml'),
      lockOf('js-yaml@4.3.2'),
    );
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('js-yaml')?.detail).toBe(
      'with the override js-yaml resolves to a reference the lockfile records no version for ' +
        '(file:vendor/js-yaml), so there is nothing to compare against the 4.3.2 the ' +
        'override-free tree resolves; neither vouched for nor offered for removal',
    );
    expect(outcome.report.removable.overrides).toEqual([]);
  });
});

describe('gco-devkit#488 — the baseline resolution fails closed', () => {
  it('row 14 — a baseline resolution that fails exits 2 and says it was the overridden tree', () => {
    const io = new FakeIo(ROOT, (yaml) =>
      yaml.includes('overrides:')
        ? { ok: false, stderr: 'ERR_PNPM_NO_MATCHING_VERSION  No matching version found' }
        : { ok: true, resolutionPerformed: true },
    )
      .seed('pnpm-workspace.yaml', capWorkspace('js-yaml', '4.3.2'))
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', lockOf('js-yaml@4.3.2'));
    const outcome = runCheck(ROOT, OPTIONS, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors).toEqual([
      'failed to re-resolve with the overrides in place:\n' +
        'ERR_PNPM_NO_MATCHING_VERSION  No matching version found',
    ]);
  });

  it('row 15 — a baseline resolution leaving no lockfile exits 2 rather than grading', () => {
    const io = new FakeIo(ROOT, (yaml, fake) => {
      if (!yaml.includes('overrides:')) fake.seed('pnpm-lock.yaml', lockOf('js-yaml@4.3.2'));
      return { ok: true, resolutionPerformed: true };
    })
      .seed('pnpm-workspace.yaml', capWorkspace('js-yaml', '4.3.2'))
      .seed('package.json', '{"name":"app"}');
    const outcome = runCheck(ROOT, OPTIONS, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors).toEqual([
      're-resolving with the overrides in place produced no pnpm lockfile — there is no ' +
        'evidence of what the overrides currently hold, and an override must never be graded ' +
        'as a floor without it',
    ]);
  });

  it('the tree is restored and no backup is left behind when the baseline fails', () => {
    const workspace = capWorkspace('js-yaml', '4.3.2');
    const io = new FakeIo(ROOT, (yaml) =>
      yaml.includes('overrides:') ? { ok: false, stderr: 'boom' } : { ok: true, resolutionPerformed: true },
    )
      .seed('pnpm-workspace.yaml', workspace)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', lockOf('js-yaml@4.3.2'));
    runCheck(ROOT, OPTIONS, io);

    expect(io.read('pnpm-workspace.yaml')).toBe(workspace);
    expect([...io.files.keys()].filter((f) => f.endsWith('.override-check-backup'))).toEqual([]);
  });
});

describe('gco-devkit#488 — the exit contract for a run whose only entry is a guarded cap', () => {
  it('exits 0 when every source was read and the cap is withheld for its named reason (gco-devkit#1545)', () => {
    const io = capIo(
      capWorkspace('js-yaml', '<4'),
      lockOf('js-yaml@3.15.2'),
      lockOf('js-yaml@4.3.2'),
    );
    io.seed('renovate.json', JSON.stringify({ extends: ['local>galanov-and-co/gco-devkit'] }));
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.errors).toEqual([]);
    expect(outcome.report.notes.join('\n')).toContain('js-yaml');
  });

  it('exits 2 when the same cap sits beside a Renovate half that was never read', () => {
    // No Renovate config: a source the checker could not look at.
    const io = capIo(
      capWorkspace('js-yaml', '<4'),
      lockOf('js-yaml@3.15.2'),
      lockOf('js-yaml@4.3.2'),
    );
    const outcome = runCheck(ROOT, OPTIONS, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors).toHaveLength(1);
    expect(outcome.report.errors[0]).toContain('nothing was checked');
  });

  it('row 2c — one decided sibling keeps the section checked and the run at exit 1', () => {
    const workspace = [
      'packages:',
      "  - 'app'",
      'overrides:',
      "  'js-yaml': '<4'",
      "  'minimist': '1.2.8'",
      '',
    ].join('\n');
    const io = capIo(workspace, lockOf('js-yaml@3.15.2'), lockOf('js-yaml@4.3.2'));
    const { outcome, byKey } = entriesOf(io);

    expect(byKey.get('js-yaml')?.verdict).toBe('SKIPPED');
    expect(byKey.get('minimist')?.verdict).toBe('NOT USED');
    expect(outcome.report.removable.overrides).toEqual(['minimist']);
    expect(outcome.exitCode).toBe(1);
  });
});

/**
 * gco-devkit#1545: gco-app-stub's scheduled run on 2026-11-24 failed with
 * "0 stale, 0 not used, 0 needed, 4 skipped, 0 error" — a hold-down and a
 * parent-scoped key, each withheld on principle after the probe read the
 * evidence. Keeping a needed override cannot change that result, so exiting 2
 * on it failed every week with nothing to fix. Withheld is a look that ended in
 * a named refusal; a source not read, or an entry skipped before any probe, is
 * no look at all and still exits 2.
 */
describe('gco-devkit#1545 — a run whose every entry is withheld on principle passes', () => {
  // A hold-down (js-yaml: lower with the override than without) and a
  // parent-scoped key (eslint>minimatch: below the floor, edge undecidable).
  const WITHHELD_WORKSPACE = [
    'packages:',
    "  - 'app'",
    'overrides:',
    '  # RETIRE: when upstream supports js-yaml 4.',
    "  'js-yaml': '<4'",
    '  # RETIRE: when eslint ships minimatch >= 3.1.2.',
    "  'eslint>minimatch': '3.1.2'",
    '',
  ].join('\n');
  const WITH = lockOf('js-yaml@3.15.2', 'minimatch@3.1.2');
  const WITHOUT = lockOf('js-yaml@4.3.2', 'minimatch@3.0.4');
  const NO_CAPS = JSON.stringify({ extends: ['local>galanov-and-co/gco-devkit'] });
  const ONE_CAP = JSON.stringify({
    packageRules: [{ matchPackageNames: ['eslint'], allowedVersions: '<10' }],
  });

  function withheldIo(workspace = WITHHELD_WORKSPACE): FakeIo {
    return capIo(workspace, WITH, WITHOUT);
  }

  it('exits 0, prints a note naming every withheld entry, and reports no error', () => {
    const io = withheldIo().seed('renovate.json', NO_CAPS);
    const { outcome, byKey } = entriesOf(io, { apply: false, skipRegistry: false });

    expect(byKey.get('js-yaml')?.detail).toContain('held down, not held up');
    expect(byKey.get('eslint>minimatch')?.detail).toContain('undecidable from the lockfile');
    expect(outcome.exitCode).toBe(0);
    expect(outcome.report.errors).toEqual([]);
    expect(outcome.report.removable.overrides).toEqual([]);
    expect(io.output).toContain('Notes');
    expect(io.output).toContain('withheld');
    expect(io.output).toContain('js-yaml');
    expect(io.output).toContain('eslint>minimatch');
    expect(io.output).toContain('NOT evidence');
  });

  it('exits 0 when the only entries are `catalog:` ones and withheld ones', () => {
    const workspace = WITHHELD_WORKSPACE + "  'lib': 'catalog:'\n  'cli>lib': 'catalog:tools'\n";
    const io = withheldIo(workspace).seed('renovate.json', NO_CAPS);
    const { outcome, byKey } = entriesOf(io, { apply: false, skipRegistry: false });

    expect(byKey.get('lib')?.detail).toContain('the catalog');
    expect(outcome.report.errors).toEqual([]);
    expect(outcome.report.removable.overrides).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });

  it('exits 0 when every entry is a `catalog:` one', () => {
    const io = makeIo("overrides:\n  'lib': 'catalog:'\n").seed('renovate.json', NO_CAPS);

    expect(runCheck(ROOT, { apply: false, skipRegistry: false }, io).exitCode).toBe(0);
  });

  it('exits 2 when a `catalog:` entry has a key that cannot be parsed', () => {
    const io = withheldIo(WITHHELD_WORKSPACE + "  'cli>': 'catalog:'\n").seed('renovate.json', NO_CAPS);

    expect(runCheck(ROOT, { apply: false, skipRegistry: false }, io).exitCode).toBe(2);
  });

  it('exits 2 when a registry lookup failed beside the withheld entries', () => {
    const io = withheldIo().seed('renovate.json', ONE_CAP);
    io.registryError = 'getaddrinfo ENOTFOUND registry.npmjs.org';
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('registry lookup for eslint failed');
  });

  it('exits 2 when --skip-registry left a cap unjudged beside the withheld entries', () => {
    const io = withheldIo().seed('renovate.json', ONE_CAP);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: true }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('at least one source was skipped');
  });

  it('exits 2 when no Renovate config was found beside the withheld entries', () => {
    const io = withheldIo();
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('at least one source was skipped');
  });

  it('exits 2 when a sibling override was skipped before any probe (non-semver specifier)', () => {
    const io = withheldIo(
      WITHHELD_WORKSPACE.replace("  'eslint>minimatch': '3.1.2'", "  'eslint>minimatch': 'link:../m'"),
    ).seed('renovate.json', NO_CAPS);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('nothing was checked');
  });

  it('exits 2 when the peer check is disarmed beside the withheld entries', () => {
    const io = withheldIo(
      WITHHELD_WORKSPACE +
        "peerDependencyRules:\n  allowedVersions:\n    'a>b': '2'\n",
    ).seed('renovate.json', NO_CAPS);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('nothing was checked');
  });

  it('exits 2 when the root package.json carries a pnpm block', () => {
    const io = capIo(WITHHELD_WORKSPACE, WITH, WITHOUT)
      .seed('renovate.json', NO_CAPS)
      .seed('package.json', JSON.stringify({ name: 'app', pnpm: { overrides: { a: '1' } } }));
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('package.json carries `pnpm.overrides`');
  });

  it('exits 2 when the baseline resolution fails', () => {
    const io = new FakeIo(ROOT, () => ({ ok: false, stderr: 'ERR_PNPM_FETCH_401' }))
      .seed('pnpm-workspace.yaml', WITHHELD_WORKSPACE)
      .seed('package.json', '{"name":"app"}')
      .seed('pnpm-lock.yaml', WITH)
      .seed('renovate.json', NO_CAPS);
    const outcome = runCheck(ROOT, { apply: false, skipRegistry: false }, io);

    expect(outcome.exitCode).toBe(2);
    expect(outcome.report.errors.join('\n')).toContain('failed to re-resolve');
  });
});
