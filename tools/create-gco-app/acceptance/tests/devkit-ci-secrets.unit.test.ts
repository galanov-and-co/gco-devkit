/**
 * UNIT — devkit's OWN `.github/**` satisfies the secrets-management convention
 * (`portfolio/rules/secrets.md` §4), plus the negatives that prove each predicate
 * rejects the violation it claims to catch.
 *
 * WHY THIS IS A UNIT TEST AND NOT AN ACCEPTANCE ONE. Every assertion here reads
 * `DEVKIT_ROOT` — devkit’s own reusable workflows and composite actions — or is
 * a pure function exercised against an inlined string. None of them generates,
 * installs or reads a scaffold, so none of them is testing the scaffolder. They
 * lived in `t1-ci-born-compliance.acceptance.test.ts`, which meant they only ran
 * when someone invoked the acceptance suite by hand, and no CI workflow does.
 * Here they gate every PR, at no measurable cost.
 *
 * The scaffold-facing half of the convention — that a GENERATED repo's emitted
 * workflows are born compliant — stays in `t1-ci-born-compliance`, and both
 * halves share one copy of the predicates (`harness/ci-secrets.ts`).
 *
 * `harness/devkit-root.js` and `harness/ci-secrets.js` are imported DIRECTLY,
 * never through `harness/index.js`: the barrel pulls `capabilities`,
 * `shared-scaffolds` and `live-stack` into the default `pnpm test` graph, under
 * a run that declares no `GCO_ACCEPTANCE_CAPS`.
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  BUILTIN_TOKEN,
  PACKAGES_ENV_VAR,
  PACKAGES_SECRET,
  SECRET_VALUE_PATTERNS,
  declaresPackagesSecret,
  ghcrLoginPassword,
  grantsPackagesRead,
  installsPrivateNpmPackages,
  mapsPackagesEnv,
  pullsPrivateGhcrImage,
  reusableDeclaresPackagesSecret,
  reusableMapsPackagesEnv,
  reusableReadsPackages,
  secretRefs,
  devkitOwnCiAuthIsWired,
  selectsPackagesTokenWithFallback,
  varRefs,
} from '../harness/ci-secrets.js';

describe('devkit CI — the secrets convention holds in devkit’s own .github/**', () => {
  // ── (b2) the private GHCR pull rides the SAME organization secret ──────────

  it('(b2) every ghcr.io login that pulls a private galanov-and-co image uses PACKAGES_READ_TOKEN', async () => {
    // `ghcr.io/galanov-and-co/vrt-runner` is a PRIVATE, UNLINKED container
    // package — the same failure as the npm packages, in the other registry. It
    // survives on GITHUB_TOKEN today only because an Actions-access grant still
    // covers each repo, and Phase 7 removes those grants. A regression to
    // `secrets.GITHUB_TOKEN` here would 403 frontend VRT in every repo the day
    // the last grant goes, so this is a standing guard, not a one-off check.
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const files = (await readdir(wfDir)).filter((f) => f.endsWith('.yml'));

    const logins: { file: string; password: string | undefined }[] = [];
    for (const f of files) {
      const text = await readFile(path.join(wfDir, f), 'utf-8');
      if (!pullsPrivateGhcrImage(text)) continue;
      logins.push({ file: f, password: ghcrLoginPassword(text) });
    }

    // No-op guard: the two frontend reusables really do log in to ghcr.io.
    expect(
      logins.map((l) => l.file).sort(),
      'no devkit reusable logs in to ghcr.io — (b2) would be vacuous',
    ).toEqual(['gco-frontend-ci.yml', 'gco-frontend-vrt-baselines.yml']);

    const offenders = logins
      .filter((l) => l.password !== PACKAGES_SECRET)
      .map((l) => `${l.file}: password ← secrets.${l.password ?? '<none>'}`);
    expect(
      offenders,
      `a private ghcr.io pull authenticates with something other than ${PACKAGES_SECRET}. ` +
        'The built-in token reaches the vrt-runner image only through a per-package ' +
        `Actions-access grant, which Phase 7 removes: ${offenders.join('; ')}`,
    ).toEqual([]);
  });

  // ── devkit's OWN Build & Test is the only real consumer ───────────────────

  it("devkit-ci.yml writes the packages credential where the e2e's nested install reads it", async () => {
    // THE ONE WORKFLOW IN THE PORTFOLIO THAT ACTUALLY FETCHES THESE TARBALLS.
    // Everywhere else `@galanov-and-co/*` resolves as a workspace link; only the
    // create-gco-app e2e scaffolds a project and runs a real `pnpm install` in it.
    // So this file is where a mis-written credential turns into a 401, and it was
    // outside `registryAuthIsWired`'s reach for as long as that guard existed —
    // which is exactly why the `~/.npmrc` form went on shipping here (#304).
    //
    // The predicate is the composite's, unchanged: select PACKAGES_READ_TOKEN with an
    // announced github.token backout, write to `${NPM_CONFIG_USERCONFIG:-…}` rather
    // than to `$HOME/.npmrc`, and append with a LEADING-NEWLINE printf. A workflow
    // that regresses on any of those fails here, in a second, instead of ten minutes
    // into a scaffolder e2e with a message that names neither the file nor the token.
    expect(
      await devkitOwnCiAuthIsWired(),
      '.github/workflows/devkit-ci.yml no longer selects PACKAGES_READ_TOKEN with an ' +
        'announced fallback, or no longer writes the credential to the userconfig ' +
        'path with a leading-newline printf. A credential in $HOME/.npmrc is not ' +
        'durable for the length of a job on the self-hosted fleet: /root/.npmrc is on ' +
        "the fleet's periodic credential-reclaim list, and the nested `pnpm install` " +
        'the e2e spawns is what pays for it.',
    ).toBe(true);
  });

  // ── Negatives — each predicate rejects the violation it claims to catch ────

  it('negative — the package-auth chain rejects a callee that declares or maps nothing', async () => {
    // Every reusable a scaffolded repo can reach that reads private packages
    // must BOTH declare the secret and map it. Assert on the real files.
    const installing = [
      'galanov-and-co/gco-devkit/.github/workflows/gco-workers-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-doctor.yml@v1',
      // Installs only THROUGH the build-frontend composite — no direct
      // setup-node-pnpm call site. The one the transitive walk exists to catch.
      'galanov-and-co/gco-devkit/.github/workflows/gco-frontend-vrt-baselines.yml@v1',
    ];
    for (const ref of installing) {
      expect(
        await reusableDeclaresPackagesSecret(ref),
        `${ref} reads private packages but does not declare ${PACKAGES_SECRET}`,
      ).toBe(true);
      expect(
        await reusableMapsPackagesEnv(ref),
        `${ref} declares ${PACKAGES_SECRET} but does not map it to ${PACKAGES_ENV_VAR}`,
      ).toBe(true);
    }

    // The one reusable that legitimately keeps `packages: read` needs NEITHER —
    // it never installs and never pulls an unlinked image.
    const goDeploy =
      'galanov-and-co/gco-devkit/.github/workflows/gco-go-deploy.yml@v1';
    expect(await reusableReadsPackages(goDeploy)).toBe(false);

    // A reusable that declares nothing must be rejected.
    expect(
      await reusableDeclaresPackagesSecret(
        'galanov-and-co/gco-devkit/.github/workflows/does-not-exist.yml@v1',
      ),
    ).toBe(false);
  });

  it('negative — the predicates reject the violations they guard against', () => {
    // (b3) permission-scope extraction is real.
    expect(grantsPackagesRead({ contents: 'read' })).toBe(false);
    expect(grantsPackagesRead({ contents: 'read', packages: 'read' })).toBe(true);
    expect(grantsPackagesRead({ packages: 'write' })).toBe(true);
    expect(grantsPackagesRead(undefined)).toBe(false);

    // (b) the two package-read routes are told APART, not fused. `pnpm install`
    // is an npm read; a docker/login-action against ghcr.io is a container read.
    // A bare `ghcr.io` mention is NEITHER — `ghcr.io/google/osv-scanner` is
    // public and needs no credential, so matching it would over-demand auth.
    expect(installsPrivateNpmPackages('      - run: pnpm install --frozen-lockfile')).toBe(true);
    expect(installsPrivateNpmPackages('      - run: go build ./...')).toBe(false);
    expect(pullsPrivateGhcrImage('      - run: pnpm install')).toBe(false);

    // (b2) A COMMENT IS NOT A COMMAND, and the predicate used to think it was.
    // It was a bare `text.includes('pnpm install')` over the whole file, so the
    // adoptable-SDK notifier — whose reusable and composite action each carry the
    // sentence "This job runs no `pnpm install`, so it needs no registry
    // credential" — was classified as an installer on the strength of a sentence
    // saying it is not one, and then required to declare a secret it must never
    // be given. That is the wrong direction for a suite whose subject is keeping
    // credential scope minimal, so both forms are pinned here.
    expect(
      installsPrivateNpmPackages('    # This job runs no `pnpm install`, so it needs no token'),
    ).toBe(false);
    expect(installsPrivateNpmPackages('      - run: pnpm install # restore the lockfile')).toBe(
      true,
    );
    // A `#` with no leading whitespace is part of the token, not a comment
    // opener — so this is still a command and must still count.
    expect(installsPrivateNpmPackages('      - run: pnpm install --filter=a#b')).toBe(true);

    const login = [
      '      - uses: docker/login-action@v3',
      '        with:',
      '          registry: ghcr.io',
    ].join('\n');
    expect(
      pullsPrivateGhcrImage('        image: ghcr.io/google/osv-scanner:v2'),
      'a bare ghcr.io reference with no docker login is a PUBLIC pull and needs no credential',
    ).toBe(false);
    expect(
      pullsPrivateGhcrImage(`${login}\n      - run: docker pull ghcr.io/galanov-and-co/vrt-runner:1\n`),
      'a credentialed pull of the UNLINKED org image is exactly what needs the org secret',
    ).toBe(true);
    expect(
      pullsPrivateGhcrImage(
        `${login}\n      - run: docker manifest inspect ghcr.io/\${{ github.repository }}/api:1\n`,
      ),
      'an image the CALLING REPO published is repo-linked — the built-in token reads it, ' +
        'so this must NOT be forced onto the org secret',
    ).toBe(false);
    expect(
      pullsPrivateGhcrImage(
        `permissions:\n  packages: write\n${login}\n      - run: docker push ghcr.io/galanov-and-co/vrt-runner:1\n`,
      ),
      'a PUBLISHER pushes with the built-in token — a read:packages PAT cannot push, so ' +
        'the read and write credentials must not be conflated',
    ).toBe(false);

    // (b2) a ghcr.io login on the BUILT-IN token must be rejected — that is the
    // shape that 403s the moment Phase 7 removes the last Actions-access grant.
    const ghcrLogin = (secret: string) =>
      [
        '      - uses: docker/login-action@v3',
        '        with:',
        '          registry: ghcr.io',
        '          username: ${{ github.actor }}',
        `          password: \${{ secrets.${secret} }}`,
      ].join('\n');
    expect(ghcrLoginPassword(ghcrLogin('GITHUB_TOKEN'))).toBe(BUILTIN_TOKEN);
    expect(ghcrLoginPassword(ghcrLogin(PACKAGES_SECRET))).toBe(PACKAGES_SECRET);
    expect(ghcrLoginPassword('      - run: pnpm install')).toBeUndefined();

    // (b1) THE CALLEE HALVES. A reusable that installs but declares no secret —
    // or declares it and never maps it — leaves the composite with an empty
    // GH_PACKAGES_TOKEN, silently on the github.token fallback, and 403s on an
    // unlinked package. Both shapes must be REJECTED.
    const calleeBare = [
      'on:',
      '  workflow_call:',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  ci:',
      '    steps:',
      '      - run: pnpm install --frozen-lockfile',
    ].join('\n');
    const calleeDeclaresOnly = calleeBare.replace(
      '  workflow_call:',
      `  workflow_call:\n    secrets:\n      ${PACKAGES_SECRET}:\n        required: false`,
    );
    const calleeDeclaresAndMaps = calleeDeclaresOnly.replace(
      'permissions:',
      `env:\n  ${PACKAGES_ENV_VAR}: \${{ secrets.${PACKAGES_SECRET} }}\npermissions:`,
    );
    expect(
      declaresPackagesSecret(calleeBare),
      'a reusable that installs but declares no PACKAGES_READ_TOKEN must be REJECTED',
    ).toBe(false);
    expect(declaresPackagesSecret(calleeDeclaresOnly)).toBe(true);
    expect(
      mapsPackagesEnv(calleeDeclaresOnly),
      'declaring the secret without mapping it to GH_PACKAGES_TOKEN leaves it INERT — a ' +
        'composite cannot read the secrets context — and must be REJECTED',
    ).toBe(false);
    expect(mapsPackagesEnv(calleeDeclaresAndMaps)).toBe(true);
    // A JOB-level env mapping does not count: `secrets` is available there, but
    // the workflow-level block is what the convention pins, and job-level would
    // have to be repeated per job (and silently missed on a new one).
    expect(
      mapsPackagesEnv(
        `on:\n  workflow_call:\njobs:\n  ci:\n    env:\n      ${PACKAGES_ENV_VAR}: \${{ secrets.${PACKAGES_SECRET} }}\n`,
      ),
    ).toBe(false);

    // (b1) THE COMPOSITE HALF — the transport delivers the token; this USES it.
    // Three regressions must all be rejected: no auth line at all; an auth line
    // still hardcoded to github.token (the OLD model); and a fallback that does
    // not announce itself (which turns a broken org secret into a silent pass).
    const compositeBase = [
      'runs:',
      '  using: "composite"',
      '  steps:',
      '    - uses: actions/setup-node@v6',
      '      with:',
      '        registry-url: https://npm.pkg.github.com',
    ].join('\n');
    const compositeOldModel =
      compositeBase +
      '\n    - shell: bash\n      run: echo "//npm.pkg.github.com/:_authToken=${{ github.token }}" >> ~/.npmrc\n';
    const compositeSilentFallback =
      compositeBase +
      `\n    - shell: bash\n      run: |\n        TOKEN="\${${PACKAGES_ENV_VAR}:-\${{ github.token }}}"\n        echo "//npm.pkg.github.com/:_authToken=\${TOKEN}" >> ~/.npmrc\n`;
    const compositeNew =
      compositeSilentFallback.replace(
        'echo "//npm.pkg.github.com',
        'echo "::warning title=GitHub Packages auth::falling back"\n        echo "//npm.pkg.github.com',
      );
    expect(
      selectsPackagesTokenWithFallback(compositeBase),
      'a setup action that points npm at GitHub Packages but binds no credential must be REJECTED',
    ).toBe(false);
    expect(
      selectsPackagesTokenWithFallback(compositeOldModel),
      'the OLD model — auth hardcoded to github.token — cannot read an unlinked package ' +
        'and must be REJECTED',
    ).toBe(false);
    expect(
      selectsPackagesTokenWithFallback(compositeSilentFallback),
      'a fallback that does not ::warning masks a broken org secret behind a green tick — ' +
        'the exact failure this plan exists to remove — and must be REJECTED',
    ).toBe(false);
    // The wrong-file shape: everything above is correct — org secret, fallback, warning —
    // but the credential lands in ~/.npmrc, which pnpm never reads once setup-node's
    // registry-url has redirected the userconfig. This SHIPPED, and only a freshly
    // scaffolded repo caught it: 424 public packages installed, then every private
    // @galanov-and-co/* tarball 401'd.
    expect(
      selectsPackagesTokenWithFallback(compositeNew),
      'a composite that writes the credential to ~/.npmrc authenticates NOTHING — ' +
        'setup-node registry-url redirects the userconfig to NPM_CONFIG_USERCONFIG — ' +
        'and must be REJECTED',
    ).toBe(false);

    // Right file, but a bare `echo >>`: setup-node's npmrc has no trailing newline, so this
    // splices the token onto the end of its last line — corrupting the scoped registry AND
    // leaving the ${NODE_AUTH_TOKEN} placeholder as the only credential. This is the shape
    // that actually shipped and 401'd.
    const compositeSplicedLine = compositeNew.replace(
      'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> ~/.npmrc',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"\n        ' +
        'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> "$NPMRC_PATH"',
    );
    expect(
      selectsPackagesTokenWithFallback(compositeSplicedLine),
      'appending with `echo` splices the credential onto setup-node\'s unterminated last ' +
        'line — the placeholder stays the effective token and every private tarball 401s — ' +
        'so it must be REJECTED',
    ).toBe(false);

    const compositeCorrect = compositeNew.replace(
      'echo "//npm.pkg.github.com/:_authToken=${TOKEN}" >> ~/.npmrc',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"\n        ' +
        "printf '\\n//npm.pkg.github.com/:_authToken=%s\\n' \"$TOKEN\" >> \"$NPMRC_PATH\"",
    );
    expect(selectsPackagesTokenWithFallback(compositeCorrect)).toBe(true);

    // (a)/(c) secret-reference extraction is real.
    expect(secretRefs('token: ${{ secrets.EXPO_TOKEN }}')).toEqual(['EXPO_TOKEN']);
    expect(secretRefs('SENTRY_ORG: ${{ secrets.SENTRY_ORG }}')).toEqual([
      'SENTRY_ORG',
    ]);
    expect(varRefs('sentry-org: ${{ vars.SENTRY_ORG }}')).toEqual(['SENTRY_ORG']);
    expect(secretRefs('sentry-org: ${{ vars.SENTRY_ORG }}')).toEqual([]);

    // (e) a committed value is caught; an expression is not.
    const value = 'ghp_' + 'a'.repeat(36);
    expect(SECRET_VALUE_PATTERNS.some((re) => re.test(`token: ${value}`))).toBe(true);
    expect(
      SECRET_VALUE_PATTERNS.some((re) =>
        re.test('token: ${{ secrets.RENOVATE_TOKEN }}'),
      ),
    ).toBe(false);
  });});

// ── gco-devkit#212: the e2e stack build reads the credential CI actually wrote ──
//
// THE CROSS-REPO CONTRACT. Every scaffolded compose.yaml declares the build secret as
// `npmrc: file: ${NPMRC_PATH:-${HOME}/.npmrc}` (templates/root/compose.yaml.eta,
// src/scaffold/project-files/compose.ts). On the fleet `$HOME` is `/root`, and
// `/root/.npmrc` is never written by CI — setup-node-pnpm writes the token to the
// NPM_CONFIG_USERCONFIG file under $RUNNER_TEMP — and gco-infra's job-started.sh scrubs
// `/root/.npmrc` at every job start. With NPMRC_PATH unset, buildx stats the home path
// while loading the bake definition and `pnpm stack:up` dies with
// `failed to stat /root/.npmrc` (nightale run 38348083055, job 115134018395).
// The step that runs `pnpm stack:up` must therefore set NPMRC_PATH from
// `env.NPM_CONFIG_USERCONFIG`, and no workflow may "fix" it by writing the PAT to the
// home file: that is a live credential in the container's writable layer, the residue
// the scrub exists to remove.
//
// THE MAPPING RESTS ON ONE INPUT OF THE COMPOSITE. `NPM_CONFIG_USERCONFIG` exists in the
// job environment only because setup-node-pnpm passes `registry-url` to
// actions/setup-node. Without it the expression is empty, compose is back on
// `${HOME}/.npmrc`, and the composite's own `${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}`
// default sends the PAT to that same home file: the build then succeeds, with the
// credential in the place it must never be. So `registry-url` is pinned here too.
//
// WHAT THIS BLOCK CHECKS, AND NO MORE: (1) the mapping on every stack-up step; (2)
// `registry-url` on the composite's setup-node step; (3) that no scanned line names the
// home npmrc as the direct target of a shell write. It does not follow a path through a
// variable, so it does not see the composite's default above. (2) is what covers that.

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
}
interface Workflow {
  jobs?: Record<string, { steps?: Step[] }>;
}

/**
 * A `run` that builds or starts the compose stack: the `stack:up` script under any pnpm
 * spelling (`pnpm stack:up`, `pnpm run stack:up`), or `docker compose … up|build` itself.
 */
const STACK_UP = /\bpnpm\b[^\n]*\bstack:up\b|\bdocker\s+compose\b[^\n]*\s(?:up|build)\b/;

/** Every step, across every job, whose `run` builds or starts the compose stack. */
function stackUpSteps(text: string): Step[] {
  const wf = parseYaml(text) as Workflow;
  return Object.values(wf.jobs ?? {}).flatMap((job) =>
    (job.steps ?? []).filter((s) => STACK_UP.test(s.run ?? '')),
  );
}

const NPMRC_PATH_FROM_USERCONFIG = '${{ env.NPM_CONFIG_USERCONFIG }}';

const PACKAGES_REGISTRY_URL = 'https://npm.pkg.github.com';

/** Every `actions/setup-node` step of a composite action. */
function setupNodeSteps(text: string): Step[] {
  const action = parseYaml(text) as { runs?: { steps?: Step[] } };
  return (action.runs?.steps ?? []).filter((s) => (s.uses ?? '').startsWith('actions/setup-node@'));
}

/** The home directory as a shell line spells it: `~`, `$HOME`, `"$HOME"`, `${HOME}`, `${HOME:-…}`, or a literal. */
const HOME_DIR = String.raw`(?:~|"?\$HOME"?|"?\$\{HOME(?::?[-=][^}]*)?\}"?|\/root|\/github\/home)`;

/**
 * A line that names the home npmrc as the direct target of a redirect, `tee`,
 * `cp`/`mv`/`install`/`ln`, `--userconfig`, or a shell variable assignment.
 */
const HOME_NPMRC_WRITE = new RegExp(
  String.raw`(?:>>?|\btee\b(?:\s+-a)?|\b(?:cp|mv|install|ln)\b[^\n]*?|--userconfig(?:=|\s)|(?:^|\s)[A-Za-z_]\w*=)\s*["']?` +
    HOME_DIR +
    String.raw`\/\.npmrc\b`,
);

function writesHomeNpmrc(text: string): boolean {
  return text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .some((line) => HOME_NPMRC_WRITE.test(line));
}

describe('gco-e2e-ci — the stack build reads the credential CI wrote (gco-devkit#212)', () => {
  it('every stack-up step in a gco-*.yml reusable maps NPMRC_PATH from env.NPM_CONFIG_USERCONFIG', async () => {
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const reusables = (await readdir(wfDir)).filter((f) => /^gco-.*\.yml$/.test(f)).sort();
    const found: string[] = [];
    for (const f of reusables) {
      const steps = stackUpSteps(await readFile(path.join(wfDir, f), 'utf-8'));
      for (const step of steps) {
        found.push(f);
        expect(
          step.env?.['NPMRC_PATH'],
          `${f}: step "${step.name ?? '<unnamed>'}" brings the stack up without NPMRC_PATH. ` +
            "compose.yaml's npmrc build secret then falls back to $HOME/.npmrc, which CI never " +
            'writes and the fleet scrubs, and buildx fails with `failed to stat /root/.npmrc`.',
        ).toBe(NPMRC_PATH_FROM_USERCONFIG);
      }
    }
    expect(
      found,
      'no stack-up step found in gco-e2e-ci.yml — this guard would be vacuous',
    ).toContain('gco-e2e-ci.yml');
  });

  it('setup-node-pnpm passes registry-url to actions/setup-node, the input that exports NPM_CONFIG_USERCONFIG', async () => {
    const text = await readFile(
      path.join(DEVKIT_ROOT, '.github/actions/setup-node-pnpm/action.yml'),
      'utf-8',
    );
    const steps = setupNodeSteps(text);
    expect(
      steps.length,
      'setup-node-pnpm has no actions/setup-node step — this guard would be vacuous',
    ).toBeGreaterThan(0);
    for (const step of steps) {
      expect(
        step.with?.['registry-url'],
        'setup-node-pnpm calls actions/setup-node without `registry-url`. setup-node then exports ' +
          'no NPM_CONFIG_USERCONFIG, so gco-e2e-ci.yml maps NPMRC_PATH to an empty string, ' +
          'compose falls back to $HOME/.npmrc, and the composite writes the PAT to that home ' +
          'file through its `${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}` default.',
      ).toBe(PACKAGES_REGISTRY_URL);
    }
  });

  it('no line in a workflow or in a file under .github/actions names the home npmrc as a direct write target', async () => {
    // Every workflow (gco-* and devkit-* alike) and every file a composite action ships,
    // its sibling scripts included. Read failures throw: an unreadable file is not a pass.
    const files: string[] = [];
    for (const dir of ['.github/workflows', '.github/actions']) {
      const entries = await readdir(path.join(DEVKIT_ROOT, dir), {
        recursive: true,
        withFileTypes: true,
      });
      for (const e of entries) {
        if (e.isFile()) files.push(path.join(e.parentPath, e.name));
      }
    }
    const rel = files.map((f) => path.relative(DEVKIT_ROOT, f));
    expect(rel).toContain('.github/workflows/gco-e2e-ci.yml');
    expect(rel).toContain('.github/workflows/devkit-ci.yml');
    expect(rel).toContain('.github/actions/setup-node-pnpm/action.yml');
    expect(rel).toContain('.github/actions/setup-browser-cache/assert-baked-browsers.sh');
    const offenders: string[] = [];
    for (const f of files) {
      if (writesHomeNpmrc(await readFile(f, 'utf-8'))) {
        offenders.push(path.relative(DEVKIT_ROOT, f));
      }
    }
    expect(
      offenders,
      'a line targets the home npmrc. On the fleet that is ' +
        '/root/.npmrc: a live PAT in the container writable layer, scrubbed at the next job start. ' +
        'Point consumers at NPM_CONFIG_USERCONFIG instead (NPMRC_PATH for compose).',
    ).toEqual([]);
  });

  it('negative — the predicates reject the violations they guard against', () => {
    const wf = (env: string) =>
      [
        'jobs:',
        '  e2e:',
        '    steps:',
        '      - name: Start full stack',
        env,
        '        run: pnpm stack:up -- -d',
      ]
        .filter(Boolean)
        .join('\n');
    expect(stackUpSteps(wf(''))[0]?.env?.['NPMRC_PATH']).toBeUndefined();
    expect(
      stackUpSteps(wf('        env:\n          NPMRC_PATH: ${{ env.NPM_CONFIG_USERCONFIG }}'))[0]
        ?.env?.['NPMRC_PATH'],
    ).toBe(NPMRC_PATH_FROM_USERCONFIG);
    expect(stackUpSteps('jobs:\n  a:\n    steps:\n      - run: pnpm stack:down\n')).toEqual([]);
    const oneStep = (run: string) => `jobs:\n  a:\n    steps:\n      - run: ${run}\n`;
    const ups = [
      'pnpm stack:up',
      'pnpm run stack:up -- -d',
      'pnpm -w run stack:up',
      'docker compose up -d --build',
      'docker compose -f compose.yaml build',
    ];
    // Whole lists, so a red names every spelling the predicate misses, not the first.
    expect(ups.filter((run) => stackUpSteps(oneStep(run)).length !== 1)).toEqual([]);
    const notUps = ['docker compose down', 'docker compose config', 'docker compose ps'];
    expect(notUps.filter((run) => stackUpSteps(oneStep(run)).length !== 0)).toEqual([]);

    const action = (withBlock: string) =>
      ['runs:', '  steps:', '    - uses: actions/setup-node@v6', withBlock, '    - run: node -v']
        .filter(Boolean)
        .join('\n');
    expect(setupNodeSteps(action(''))).toHaveLength(1);
    expect(setupNodeSteps(action(''))[0]?.with?.['registry-url']).toBeUndefined();
    expect(
      setupNodeSteps(action('      with:\n        node-version: 24'))[0]?.with?.['registry-url'],
    ).toBeUndefined();
    expect(
      setupNodeSteps(
        action(
          '      with:\n        # registry-url: https://npm.pkg.github.com\n        node-version: 24',
        ),
      )[0]?.with?.['registry-url'],
    ).toBeUndefined();
    expect(
      setupNodeSteps(action('      with:\n        registry-url: https://npm.pkg.github.com'))[0]
        ?.with?.['registry-url'],
    ).toBe(PACKAGES_REGISTRY_URL);
    expect(setupNodeSteps('runs:\n  steps:\n    - uses: pnpm/action-setup@v4\n')).toEqual([]);

    const bad = [
      'printf \'%s\' "$T" >> ~/.npmrc',
      'echo "x" > $HOME/.npmrc',
      'echo "x" >> "${HOME}/.npmrc"',
      'echo x | tee -a /root/.npmrc',
      'cp "$NPM_CONFIG_USERCONFIG" /root/.npmrc',
      'echo "x" >> "$HOME"/.npmrc',
      'echo "x" >> "${HOME:-/root}/.npmrc"',
      'echo "x" >> /github/home/.npmrc',
      'ln -f "$NPM_CONFIG_USERCONFIG" /root/.npmrc',
      'npm config set //npm.pkg.github.com/:_authToken "$T" --userconfig ~/.npmrc',
      'npm config set //npm.pkg.github.com/:_authToken "$T" --userconfig=$HOME/.npmrc',
      'NPMRC_PATH="$HOME/.npmrc"',
      'NPMRC_PATH=~/.npmrc',
    ];
    expect(bad.filter((line) => !writesHomeNpmrc(`        ${line}`))).toEqual([]);
    const ok = [
      'printf \'\\n//npm.pkg.github.com/:_authToken=%s\\n\' "$TOKEN" >> "$NPMRC_PATH"',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-$HOME/.npmrc}"',
      '# never write >> ~/.npmrc here',
      'RUN --mount=type=secret,id=npmrc,target=/root/.npmrc pnpm install',
      'NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-${RUNNER_TEMP}/.npmrc}"',
      "printf '@galanov-and-co:registry=https://npm.pkg.github.com\\n' > .npmrc",
      'echo "x" >> "$RUNNER_TEMP/.npmrc"',
    ];
    expect(ok.filter((line) => writesHomeNpmrc(`        ${line}`))).toEqual([]);
  });
});

// ── The e2e stack is built from the commit under test, on every job ──
//
// `docker compose up` builds an image only when its tag is missing. A fleet runner pair
// keeps its images between jobs, and the tag (`<project>-<service>`) does not change with
// the commit, so without `--build` every E2E job after the first on a pair tests the image
// an earlier job built from another commit. Measured on gco-iam, all on gco-runner-10-2:
// job 114549166359 (PR head 9dc6670f) logs `Image gco-iam-f53026cf-workers-iam Building`;
// jobs 114553992287 (push a3dd9b05) and 114554075310 (PR head 26a90581) log containers
// created and no build at all. `docker compose build` is a build already and needs no flag.

/** The lines of a `run` that bring the stack up without building it first. */
function upLinesWithoutBuild(run: string): string[] {
  return run
    .split('\n')
    .filter((line) => !/^\s*#/.test(line) && STACK_UP.test(line))
    .filter((line) => !/\bdocker\s+compose\b[^\n]*\sbuild\b/.test(line))
    .filter((line) => !/(?:^|\s)--build(?=\s|$)/.test(line));
}

describe('gco-e2e-ci — the stack is built from the commit under test', () => {
  it('every stack-up step in a gco-*.yml reusable passes --build', async () => {
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const reusables = (await readdir(wfDir)).filter((f) => /^gco-.*\.yml$/.test(f)).sort();
    const found: string[] = [];
    const offenders: string[] = [];
    for (const f of reusables) {
      for (const step of stackUpSteps(await readFile(path.join(wfDir, f), 'utf-8'))) {
        found.push(f);
        for (const line of upLinesWithoutBuild(step.run ?? '')) {
          offenders.push(`${f}: step "${step.name ?? '<unnamed>'}": ${line.trim()}`);
        }
      }
    }
    expect(
      found,
      'no stack-up step found in gco-e2e-ci.yml — this guard would be vacuous',
    ).toContain('gco-e2e-ci.yml');
    expect(
      offenders,
      'a stack-up step has no --build. Compose then reuses whatever image an earlier job left ' +
        'on the runner, and the E2E job tests another commit.',
    ).toEqual([]);
  });

  it('negative — the predicate rejects an up without --build and accepts the built forms', () => {
    const unbuilt = [
      'pnpm stack:up -- -d',
      'pnpm run stack:up -- -d',
      'pnpm stack:up -- -d --no-build',
      'pnpm stack:up -- -d --build-arg X=1',
      'docker compose up -d',
      'set -e\npnpm stack:up -- -d\necho --build',
    ];
    expect(unbuilt.filter((run) => upLinesWithoutBuild(run).length === 0)).toEqual([]);
    const built = [
      'pnpm stack:up -- -d --build',
      'pnpm stack:up -- --build -d',
      'pnpm run stack:up -- -d --build',
      'docker compose up -d --build',
      'docker compose -f compose.yaml build',
      '# pnpm stack:up -- -d\npnpm stack:up -- -d --build',
      'pnpm stack:down',
    ];
    expect(built.filter((run) => upLinesWithoutBuild(run).length !== 0)).toEqual([]);
  });
});
