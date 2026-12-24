/**
 * UNIT — devkit's OWN `.github/**` satisfies the secrets-management convention
 * (`portfolio/rules/secrets.md` §4), plus the negatives that prove each predicate
 * rejects the violation it claims to catch.
 *
 * WHY THIS IS A UNIT TEST AND NOT AN ACCEPTANCE ONE. Every assertion here reads
 * `DEVKIT_ROOT` — devkit’s own reusable workflows and composite actions — or is
 * a pure function exercised against an inlined string. None of them generates,
 * installs or reads a scaffold, so none of them is testing the scaffolder. They
 * lived in `structure-ci-born-compliance.acceptance.test.ts`, which meant they only ran
 * when someone invoked the acceptance suite by hand, and no CI workflow does.
 * Here they gate every PR, at no measurable cost.
 *
 * The scaffold-facing half of the convention — that a GENERATED repo's emitted
 * workflows are born compliant — stays in `structure-ci-born-compliance`, and both
 * halves share one copy of the predicates (`harness/ci-secrets.ts`).
 *
 * `harness/devkit-root.js` and `harness/ci-secrets.js` are imported DIRECTLY,
 * never through `harness/index.js`: the barrel pulls `capabilities`,
 * `shared-scaffolds` and `live-stack` into the default `pnpm test` graph, under
 * a run that declares no `GCO_ACCEPTANCE_CAPS`.
 */

import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import {
  BUILTIN_TOKEN,
  PACKAGES_ENV_VAR,
  PACKAGES_SECRET,
  REPO_LINKED_GHCR_REUSABLES,
  SECRET_VALUE_PATTERNS,
  declaresPackagesSecret,
  ghcrLoginPassword,
  grantsPackagesRead,
  installsPrivateNpmPackages,
  mapsPackagesEnv,
  pullsPrivateGhcrImage,
  reusableDeclaresPackagesSecret,
  reusableMapsPackagesEnv,
  readsCallerSecrets,
  reusableReadsPackages,
  secretRefs,
  DEVKIT_OWN_PACKAGE_READERS,
  devkitOwnCiPackageReadProblems,
  devkitOwnCiReadsWithBuiltinToken,
  selectsPackagesTokenWithFallback,
  varRefs,
} from '../harness/ci-secrets.js';
import { resolveReusable } from '../harness/workflows.js';

describe('devkit CI — the secrets convention holds in devkit’s own .github/**', () => {
  // ── (b2) the private GHCR pull rides the SAME organization secret ──────────

  it('(b2) every ghcr.io login that pulls a private galanov-and-co image uses the right credential', async () => {
    // `ghcr.io/galanov-and-co/vrt-runner` is a PRIVATE container package linked to
    // gco-devkit. A reusable runs in its CALLER's repository, whose built-in token
    // cannot read it, so a reusable's login presents GH__CI__PACKAGES_R_TOKEN; a
    // regression to `secrets.GITHUB_TOKEN` there would 403 frontend VRT in every
    // repo. gco-devkit's own workflows read it with their built-in token.
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const files = (await readdir(wfDir)).filter((f) => f.endsWith('.yml'));

    const logins: { file: string; password: string | undefined }[] = [];
    for (const f of files) {
      const text = await readFile(path.join(wfDir, f), 'utf-8');
      if (!pullsPrivateGhcrImage(text)) continue;
      logins.push({ file: f, password: ghcrLoginPassword(text) });
    }

    // No-op guard: the two website reusables really do log in to ghcr.io, and so do
    // devkit's own CI and its acceptance nightly, whose `acceptance-hosted` jobs run the scaffolds' `vrt:check`.
    expect(
      logins.map((l) => l.file).sort(),
      'no devkit reusable logs in to ghcr.io — (b2) would be vacuous',
    ).toEqual([
      'devkit-acceptance-nightly.yml',
      'devkit-ci.yml',
      'gco-website-ci.yml',
      'gco-website-vrt-baselines.yml',
    ]);

    const own = new Set<string>(DEVKIT_OWN_PACKAGE_READERS);
    const offenders = logins
      .filter((l) => l.password !== (own.has(l.file) ? BUILTIN_TOKEN : PACKAGES_SECRET))
      .map((l) => `${l.file}: password ← secrets.${l.password ?? '<none>'}`);
    expect(
      offenders,
      `a reusable's private ghcr.io pull must present ${PACKAGES_SECRET}, and gco-devkit's own ` +
        `workflows' must present ${BUILTIN_TOKEN}: ${offenders.join('; ')}`,
    ).toEqual([]);
  });

  // ── devkit's OWN Build & Test is the only real consumer ───────────────────

  it("devkit's own CI reads its packages with the built-in token, where the e2e's nested install reads it", async () => {
    // THE WORKFLOWS IN THE PORTFOLIO THAT ACTUALLY FETCH THESE TARBALLS from gco-devkit.
    // Everywhere else in this repository `@galanov-and-co/*` resolves as a workspace link;
    // only the scaffolder tests scaffold a project and run a real `pnpm install` in it,
    // nested four processes down (#304). Every package they fetch is published from this
    // repository and linked to it, so the job's built-in token under `packages: read` reads
    // it, and no organization package token is involved.
    expect(
      await devkitOwnCiReadsWithBuiltinToken(),
      "gco-devkit's own CI must read its packages with the built-in token: no " +
        `${PACKAGES_SECRET}, \${{ github.token }} written to the job-owned userconfig with a ` +
        'leading-newline printf, and packages: read on every job that writes it or logs in to ghcr.io',
    ).toEqual([]);
  });

  it("negative — devkitOwnCiPackageReadProblems rejects each way devkit's own CI can regress", () => {
    const good = [
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    permissions:',
      '      contents: read',
      '      packages: read',
      '    steps:',
      `      - name: Authenticate to GitHub Packages (npm)`,
      '        env:',
      '          TOKEN: ${{ github.token }}',
      '        run: |',
      '          NPMRC_PATH="${NPM_CONFIG_USERCONFIG:-${RUNNER_TEMP}/.npmrc}"',
      `          printf '\\n//npm.pkg.github.com/:_authToken=%s\\n' "$TOKEN" >> "$NPMRC_PATH"`,
      '      - name: Log in to ghcr.io',
      '        uses: docker/login-action@v4',
      '        with:',
      '          registry: ghcr.io',
      '          password: ${{ secrets.GITHUB_TOKEN }}',
      '',
    ].join('\n');
    expect(devkitOwnCiPackageReadProblems('good.yml', good)).toEqual([]);
    expect(
      devkitOwnCiPackageReadProblems('scope.yml', good.replace('      packages: read\n', '')),
      'a job that writes the built-in token without packages: read reads nothing',
    ).toHaveLength(2);
    expect(
      devkitOwnCiPackageReadProblems(
        'secret.yml',
        good.replace('TOKEN: ${{ github.token }}', `TOKEN: \${{ secrets.${PACKAGES_SECRET} }}`),
      ),
      'the organization package token is not for gco-devkit’s own CI',
    ).toHaveLength(2);
    expect(
      devkitOwnCiPackageReadProblems(
        'ghcr.yml',
        good.replace('password: ${{ secrets.GITHUB_TOKEN }}', `password: \${{ secrets.${PACKAGES_SECRET} }}`),
      ),
    ).toHaveLength(2);
    expect(
      devkitOwnCiPackageReadProblems('home.yml', good.replace('>> "$NPMRC_PATH"', '>> ~/.npmrc')),
      'a credential in $HOME/.npmrc is not durable on the self-hosted fleet',
    ).toHaveLength(1);
    expect(
      devkitOwnCiPackageReadProblems('none.yml', 'jobs:\n  test:\n    steps:\n      - run: true\n'),
    ).toContain('none.yml has no "Authenticate to GitHub Packages (npm)" step');
  });

  // ── Negatives — each predicate rejects the violation it claims to catch ────

  it('negative — the package-auth chain rejects a callee that declares or maps nothing', async () => {
    // Every reusable a scaffolded repo can reach that reads private packages
    // must BOTH declare the secret and map it. Assert on the real files.
    const installing = [
      'galanov-and-co/gco-devkit/.github/workflows/gco-workers-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-mobile-ci.yml@v1',
      'galanov-and-co/gco-devkit/.github/workflows/gco-doctor.yml@v1',
      // Installs only THROUGH the build-website composite — no direct
      // setup-node-pnpm call site. The one the transitive walk exists to catch.
      'galanov-and-co/gco-devkit/.github/workflows/gco-website-vrt-baselines.yml@v1',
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

    // The reusables that legitimately keep `packages: read` need NEITHER —
    // they never install and never pull a gco-devkit image.
    // `reusableReadsPackages` reads a missing file as `false`, so each entry's file is
    // asserted to exist first: a misspelt or deleted name must fail here, not pass.
    for (const name of REPO_LINKED_GHCR_REUSABLES) {
      const ref = `galanov-and-co/gco-devkit/.github/workflows/${name}@v1`;
      const file = resolveReusable(ref);
      expect(file, `${ref} is not a devkit reusable`).toBeDefined();
      await expect(access(file!), `${ref} names no file`).resolves.toBeUndefined();
      expect(await reusableReadsPackages(ref), ref).toBe(false);
    }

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
    expect(installsPrivateNpmPackages('        run: node ci-install.mjs --frozen-lockfile')).toBe(true);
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
    // shape that 403s once the last Actions-access grant is removed.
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
    // package linked to gco-devkit. Both shapes must be REJECTED.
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
      'a reusable that installs but declares no GH__CI__PACKAGES_R_TOKEN must be REJECTED',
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
      '    - uses: actions/setup-node@v7',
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
      'the OLD model — auth hardcoded to github.token — cannot read a gco-devkit package from a calling repository ' +
        'and must be REJECTED',
    ).toBe(false);
    expect(
      selectsPackagesTokenWithFallback(compositeSilentFallback),
      'a fallback that does not ::warning masks a broken org secret behind a green tick ' +
        'and must be REJECTED',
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

    // A computed index reads a caller secret its name never spells; the built-in token alone does not.
    expect(
      readsCallerSecrets("id: ${{ secrets[format('{0}__CLIENT_ID', vars.GCO_DEPLOY_SECRETS)] }}"),
    ).toBe(true);
    expect(readsCallerSecrets('password: ${{ secrets.GITHUB_TOKEN }}')).toBe(false);
    expect(readsCallerSecrets('token: ${{ secrets.EXPO_TOKEN }}')).toBe(true);

    // (e) a committed value is caught; an expression is not.
    const value = 'ghp_' + 'a'.repeat(36);
    expect(SECRET_VALUE_PATTERNS.some((re) => re.test(`token: ${value}`))).toBe(true);
    expect(
      SECRET_VALUE_PATTERNS.some((re) =>
        re.test('token: ${{ secrets.GH__CI__RENOVATE_RW_TOKEN }}'),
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
//
// WHAT IT DETECTS, SPELLING BY SPELLING. The guard claims no more than this list.
// - A stack-up command (`isStackUp`): `pnpm` or `npm` with a `stack:up` argument;
//   `start-stack` as the command or as an argument of `pnpm`/`npx`; `docker compose` or
//   `docker-compose` with an `up` or `build` argument; `docker buildx bake`. A command is
//   what `shellCommands` yields: comment lines and trailing ` # …` comments dropped,
//   backslash continuations joined, lines split at `&&`, `||`, `;` and `|`, leading
//   `NAME=value` assignments set aside. The split knows nothing of quoting, so a `#` or a
//   `;` inside a quoted string also ends a command. A single `&` is not a split point, so
//   in `pnpm stack:up -- -d & echo --build` the flag counts as the stack-up's own. Not
//   detected: a stack started through another script, an alias or a variable, a wrapper
//   word such as `sudo` or `time` in front of the command, or a `uses:` step.
// - The mapping: the step's own `NPMRC_PATH` must equal the expression exactly as
//   written; a job-level or workflow-level value does not count, nor does another spacing.
//   An inline `NPMRC_PATH=…` in front of a stack-up command is an offender. The job must
//   have a setup-node-pnpm step with no `if:` before its first stack-up step.
// - `registry-url`: every `actions/setup-node@…` step of the composite must carry the
//   literal URL and no `if:`. Not detected: a later step that clears or repoints
//   `NPM_CONFIG_USERCONFIG` through `$GITHUB_ENV` with a value held in a variable.
// - A home-npmrc write (`HOME_NPMRC_WRITE`): the home directory spelt `~`, `$HOME`,
//   `${HOME}`, `${HOME:-…}`, `/root`, `/github/home` or `/home/<user>`, followed by
//   `/.npmrc`, as the target of `>`/`>>`, `tee` (with `-a` or `--append`), `--userconfig`,
//   or a `NAME=` assignment (bare or inside a quoted string); or anywhere after `cp`, `mv`,
//   `install` or `ln` on the line. That last form is deliberately loose: it also reddens a
//   `cp` that reads the home file and prose that says "install … ~/.npmrc". Not detected: a
//   relative `.npmrc` after `cd ~`; any path that reaches the file through a variable; an
//   in-place edit (`sed -i … ~/.npmrc`); `>|`, the redirect that overrides `noclobber`;
//   another user's home spelt `~root`; and `npm config set` run with
//   `NPM_CONFIG_USERCONFIG` emptied inline, which writes the home file without naming it.

interface Step {
  name?: string;
  if?: unknown;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
}
interface Workflow {
  jobs?: Record<string, { steps?: Step[] }>;
}

/**
 * A `run` as its shell commands, each a list of words. Comment lines and trailing
 * ` # …` comments are dropped, backslash continuations joined, and lines split at
 * `&&`, `||`, `;` and `|`. No quoting is parsed.
 */
function shellCommands(run: string): string[][] {
  return run
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((line) => line.replace(/(?:^|\s)#.*$/, ''))
    .flatMap((line) => line.split(/&&|\|\||;|\|/))
    .map((cmd) => cmd.trim().split(/\s+/).filter(Boolean))
    .filter((words) => words.length > 0);
}

/** The leading `NAME=value` words of a command. */
function inlineAssignments(words: string[]): string[] {
  const end = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(w));
  return end === -1 ? words : words.slice(0, end);
}

/** A command with its leading `NAME=value` words set aside. */
function commandWords(words: string[]): string[] {
  return words.slice(inlineAssignments(words).length);
}

/** `docker compose … build`, `docker-compose … build` or `docker buildx bake`: a build by itself. */
function isComposeBuild(words: string[]): boolean {
  const [cmd, sub, ...rest] = commandWords(words);
  if (cmd === 'docker-compose') return [sub, ...rest].includes('build');
  if (cmd !== 'docker') return false;
  return (sub === 'compose' && rest.includes('build')) || (sub === 'buildx' && rest[0] === 'bake');
}

/**
 * A command that builds or starts the compose stack. The header of this block lists the
 * spellings; a word such as the "up" in `echo "clean up"` is not one of them.
 */
function isStackUp(words: string[]): boolean {
  const [cmd, sub, ...rest] = commandWords(words);
  const args = [sub, ...rest];
  if (cmd === 'pnpm' || cmd === 'npm') {
    return args.includes('stack:up') || (cmd === 'pnpm' && args.includes('start-stack'));
  }
  if (cmd === 'start-stack' || (cmd === 'npx' && args.includes('start-stack'))) return true;
  if (cmd === 'docker-compose') return args.includes('up') || args.includes('build');
  if (cmd === 'docker' && sub === 'compose') return rest.includes('up') || rest.includes('build');
  return isComposeBuild(words);
}

/** The stack-up commands of a `run`. */
function stackUpCommands(run: string): string[][] {
  return shellCommands(run).filter(isStackUp);
}

/** Every step, across every job, whose `run` builds or starts the compose stack. */
function stackUpSteps(text: string): Step[] {
  const wf = parseYaml(text) as Workflow;
  return Object.values(wf.jobs ?? {}).flatMap((job) =>
    (job.steps ?? []).filter((s) => stackUpCommands(s.run ?? '').length > 0),
  );
}

/** The stack-up commands of a `run` that set `NPMRC_PATH` inline, over the step's own value. */
function inlineNpmrcPathOverrides(run: string): string[] {
  return stackUpCommands(run)
    .filter((words) => inlineAssignments(words).some((w) => w.startsWith('NPMRC_PATH=')))
    .map((words) => words.join(' '));
}

const SETUP_NODE_PNPM = '/.github/actions/setup-node-pnpm@';

/**
 * The jobs that bring the stack up in a step no unconditional `setup-node-pnpm` step
 * precedes. The composite is what exports `NPM_CONFIG_USERCONFIG`; without it, or with it
 * skipped by an `if:`, the mapping is empty.
 */
function stackUpJobsWithoutComposite(text: string): string[] {
  const wf = parseYaml(text) as Workflow;
  return Object.entries(wf.jobs ?? {})
    .filter(([, job]) => {
      const steps = job.steps ?? [];
      const up = steps.findIndex((s) => stackUpCommands(s.run ?? '').length > 0);
      const composite = steps
        .slice(0, up)
        .some((s) => (s.uses ?? '').includes(SETUP_NODE_PNPM) && s.if === undefined);
      return up !== -1 && !composite;
    })
    .map(([name]) => name);
}

const NPMRC_PATH_FROM_USERCONFIG = '${{ env.NPM_CONFIG_USERCONFIG }}';

const PACKAGES_REGISTRY_URL = 'https://npm.pkg.github.com';

/** Every `actions/setup-node` step of a composite action. */
function setupNodeSteps(text: string): Step[] {
  const action = parseYaml(text) as { runs?: { steps?: Step[] } };
  return (action.runs?.steps ?? []).filter((s) => (s.uses ?? '').startsWith('actions/setup-node@'));
}

/** The home directory as a shell line spells it: `~`, `$HOME`, `"$HOME"`, `${HOME}`, `${HOME:-…}`, or a literal. */
const HOME_DIR = String.raw`(?:~|"?\$HOME"?|"?\$\{HOME(?::?[-=][^}]*)?\}"?|\/root|\/github\/home|\/home\/[\w.-]+)`;

/**
 * A line that names the home npmrc as the direct target of a redirect, `tee`,
 * `cp`/`mv`/`install`/`ln`, `--userconfig`, or a shell variable assignment. The header
 * of this block lists the spellings and the two known false reds.
 */
const HOME_NPMRC_WRITE = new RegExp(
  String.raw`(?:>>?|\btee\b(?:\s+(?:-a|--append))?|\b(?:cp|mv|install|ln)\b[^\n]*?|--userconfig(?:=|\s)|(?:^|[\s"'])[A-Za-z_]\w*=)\s*["']?` +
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
    const inlineOverrides: string[] = [];
    const jobsWithoutComposite: string[] = [];
    for (const f of reusables) {
      const text = await readFile(path.join(wfDir, f), 'utf-8');
      jobsWithoutComposite.push(...stackUpJobsWithoutComposite(text).map((j) => `${f}: job ${j}`));
      const steps = stackUpSteps(text);
      for (const step of steps) {
        found.push(f);
        inlineOverrides.push(...inlineNpmrcPathOverrides(step.run ?? '').map((c) => `${f}: ${c}`));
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
    expect(
      inlineOverrides,
      'a stack-up command sets NPMRC_PATH inline, which outranks the mapping on its step',
    ).toEqual([]);
    expect(
      jobsWithoutComposite,
      'a job brings the stack up with no unconditional setup-node-pnpm step before it. Nothing then exports ' +
        'NPM_CONFIG_USERCONFIG, the mapping is empty and compose is back on $HOME/.npmrc.',
    ).toEqual([]);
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
      expect(
        step.if,
        'the setup-node step of setup-node-pnpm is conditional: a job that skips it gets no ' +
          'NPM_CONFIG_USERCONFIG',
      ).toBeUndefined();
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
    const oneStep = (run: string) =>
      'jobs:\n  a:\n    steps:\n      - run: |\n' +
      run
        .split('\n')
        .map((line) => `          ${line}\n`)
        .join('');
    const ups = [
      'pnpm stack:up',
      'pnpm run stack:up -- -d',
      'pnpm -w run stack:up',
      'docker compose up -d --build',
      'docker compose -f compose.yaml build',
      'npm run stack:up -- -d',
      'pnpm exec start-stack -d',
      'npx start-stack -d',
      'docker-compose up -d',
      'docker buildx bake',
      'set -e\nNPMRC_PATH=/x pnpm stack:up -- -d',
      'pnpm stack:up -- \\\n  -d',
    ];
    // Whole lists, so a red names every spelling the predicate misses, not the first.
    expect(ups.filter((run) => stackUpSteps(oneStep(run)).length !== 1)).toEqual([]);
    const notUps = [
      'docker compose down',
      'docker compose config',
      'docker compose ps',
      // The word, not the command: " up" inside prose, and a stack-up named in a comment.
      'docker compose down -v || echo "nothing to clean up"',
      'echo "docker compose is up"',
      '# pnpm stack:up wrote .env above.\ncat .env',
      'cat .env # written by pnpm stack:up',
      'docker-compose down',
      'docker buildx ls',
    ];
    expect(notUps.filter((run) => stackUpSteps(oneStep(run)).length !== 0)).toEqual([]);

    expect(inlineNpmrcPathOverrides('NPMRC_PATH= pnpm stack:up -- -d --build')).toEqual([
      'NPMRC_PATH= pnpm stack:up -- -d --build',
    ]);
    expect(
      inlineNpmrcPathOverrides('set -e\nFOO=1 NPMRC_PATH=/x docker compose up -d'),
    ).toHaveLength(1);
    expect(inlineNpmrcPathOverrides('FOO=1 pnpm stack:up -- -d\nNPMRC_PATH=/x cat .env')).toEqual(
      [],
    );

    const job = (first: string) =>
      ['jobs:', '  e2e:', '    steps:', first, '      - run: pnpm stack:up -- -d --build'].join(
        '\n',
      );
    const composite = 'galanov-and-co/gco-devkit/.github/actions/setup-node-pnpm@v1';
    expect(stackUpJobsWithoutComposite(job(`      - uses: ${composite}`))).toEqual([]);
    expect(stackUpJobsWithoutComposite(job('      - uses: actions/setup-node@v7'))).toEqual([
      'e2e',
    ]);
    // A conditional composite step may not run at all.
    expect(
      stackUpJobsWithoutComposite(job(`      - if: \${{ false }}\n        uses: ${composite}`)),
    ).toEqual(['e2e']);
    // After the stack-up step is too late: the export does not exist yet when it runs.
    expect(
      stackUpJobsWithoutComposite(
        [
          'jobs:',
          '  e2e:',
          '    steps:',
          '      - run: pnpm stack:up',
          `      - uses: ${composite}`,
        ].join('\n'),
      ),
    ).toEqual(['e2e']);
    expect(
      stackUpJobsWithoutComposite('jobs:\n  lint:\n    steps:\n      - run: pnpm lint\n'),
    ).toEqual([]);

    const action = (withBlock: string) =>
      ['runs:', '  steps:', '    - uses: actions/setup-node@v7', withBlock, '    - run: node -v']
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
    expect(
      setupNodeSteps(
        'runs:\n  steps:\n    - if: ${{ false }}\n      uses: actions/setup-node@v7\n',
      )[0]?.if,
    ).toBe('${{ false }}');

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
      'echo x | tee --append ~/.npmrc',
      'echo x >> /home/runner/.npmrc',
      'echo "NPM_CONFIG_USERCONFIG=$HOME/.npmrc" >> "$GITHUB_ENV"',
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
      'echo "NPM_CONFIG_USERCONFIG=${NPMRC_PATH}" >> "$GITHUB_ENV"',
    ];
    expect(ok.filter((line) => writesHomeNpmrc(`        ${line}`))).toEqual([]);
  });
});

// ── The e2e stack is built from the commit under test, on every job ──
//
// `docker compose up` builds an image only when its tag is missing. A fleet runner pair
// keeps its images between jobs, and the tag (`<project>-<service>`) does not change with
// the commit, so without `--build` a job that finds the image on its runner builds nothing
// and tests whatever commit that image was built from. Measured on gco-iam, all on
// gco-runner-10-2: job 114549166359 (PR head 9dc6670f) logs
// `Image gco-iam-f53026cf-workers-iam Building`; jobs 114553992287 (push a3dd9b05) and
// 114554075310 (PR head 26a90581) log containers created and no build at all.
//
// WHAT IT DETECTS: every stack-up command (the spellings in the header of the block above)
// must carry `--build` as a word of its own, in that command: not in a comment, not in a
// neighbouring command on the line (as `shellCommands` splits it; a single `&` does not
// split), not as `--build=…` or `--build-arg`. A command that is a
// build by itself (`docker compose … build`, `docker buildx bake`) needs no flag, and it
// does not excuse an `up` that runs beside it. Whether start-stack hands the flag to
// `docker compose up` is not checked here.

/** The stack-up commands of a `run` that do not build the stack first. */
function upCommandsWithoutBuild(run: string): string[] {
  return stackUpCommands(run)
    .filter((words) => !isComposeBuild(words) && !words.includes('--build'))
    .map((words) => words.join(' '));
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
        for (const cmd of upCommandsWithoutBuild(step.run ?? '')) {
          offenders.push(`${f}: step "${step.name ?? '<unnamed>'}": ${cmd}`);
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
      // The flag must be a word of the stack-up command itself.
      'pnpm stack:up -- -d # --build breaks nothing',
      'pnpm stack:up -- -d && echo --build',
      'docker compose up -d && docker compose build',
      'pnpm stack:up -- -d --build=false',
      'npm run stack:up -- -d',
      'docker-compose up -d',
    ];
    expect(unbuilt.filter((run) => upCommandsWithoutBuild(run).length === 0)).toEqual([]);
    const built = [
      'pnpm stack:up -- -d --build',
      'pnpm stack:up -- --build -d',
      'pnpm run stack:up -- -d --build',
      'docker compose up -d --build',
      'docker compose -f compose.yaml build',
      '# pnpm stack:up -- -d\npnpm stack:up -- -d --build',
      'pnpm stack:down',
      'pnpm stack:up -- \\\n  -d --build',
      'docker compose build && docker compose up -d --build',
      'docker buildx bake',
      'docker compose down -v || echo "nothing to clean up"',
    ];
    expect(built.filter((run) => upCommandsWithoutBuild(run).length !== 0)).toEqual([]);
  });
});

// ── The e2e stack's named volumes leave with the job ──
//
// `docker compose down` removes containers and networks and keeps named volumes. A fleet
// runner pair keeps them too: gco-infra's job-started.sh removes every container with
// `docker rm -f -v`, which "takes only anonymous ones" (its own comment, at
// docker/gco-runner/hooks/job-started.sh). nightale job 115140540789 logged
// `Volume nightale_wrangler-state-api Created` and its teardown logged containers and the
// network removed, and no volume.
//
// WHAT IT DETECTS: every stack teardown command in a gco-*.yml must carry `--volumes` or
// `-v` as a word of its own, in that command (`shellCommands`, as above). A teardown
// command (`isStackDown`) is `pnpm` or `npm` with a `stack:down` argument, or `docker
// compose` or `docker-compose` with a `down` argument. pnpm passes a `--` on to the script
// with the words after it, so a `--` in a pnpm teardown is an offender, and so is a flag in
// front of the script name, which is pnpm's own. What `docker compose down -- -v` then does
// was not run. npm is the other way round: it hands over only what follows `--`. For compose
// the flag counts only after `down`. Not detected: a
// teardown through another script, an alias or a variable, or a `uses:` step; and whether
// the caller's `stack:down` script is `docker compose down` at all.

/** A command that tears the compose stack down. */
function isStackDown(words: string[]): boolean {
  const [cmd, sub, ...rest] = commandWords(words);
  if (cmd === 'pnpm' || cmd === 'npm') return [sub, ...rest].includes('stack:down');
  if (cmd === 'docker-compose') return [sub, ...rest].includes('down');
  return cmd === 'docker' && sub === 'compose' && rest.includes('down');
}

/** Whether a teardown command removes the stack's named volumes. */
function removesVolumes(words: string[]): boolean {
  const [cmd, ...args] = commandWords(words);
  const flag = args.findIndex((w) => w === '--volumes' || w === '-v');
  if (flag === -1) return false;
  const separator = args.indexOf('--');
  if (cmd === 'pnpm') return separator === -1 && args.indexOf('stack:down') < flag;
  if (cmd === 'npm') return separator !== -1 && separator < flag;
  return args.indexOf('down') < flag;
}

/** The teardown commands of a `run`. */
function stackDownCommands(run: string): string[][] {
  return shellCommands(run).filter(isStackDown);
}

/** The teardown commands of a `run` that leave named volumes behind. */
function downCommandsKeepingVolumes(run: string): string[] {
  return stackDownCommands(run)
    .filter((words) => !removesVolumes(words))
    .map((words) => words.join(' '));
}

describe('gco-e2e-ci — the teardown removes the stack’s named volumes', () => {
  it('every stack teardown in a gco-*.yml reusable removes volumes, in a step that always runs', async () => {
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const reusables = (await readdir(wfDir)).filter((f) => /^gco-.*\.yml$/.test(f)).sort();
    const found: string[] = [];
    const offenders: string[] = [];
    const conditional: string[] = [];
    for (const f of reusables) {
      const wf = parseYaml(await readFile(path.join(wfDir, f), 'utf-8')) as Workflow;
      for (const step of Object.values(wf.jobs ?? {}).flatMap((job) => job.steps ?? [])) {
        if (stackDownCommands(step.run ?? '').length === 0) continue;
        found.push(f);
        offenders.push(
          ...downCommandsKeepingVolumes(step.run ?? '').map(
            (cmd) => `${f}: step "${step.name ?? '<unnamed>'}": ${cmd}`,
          ),
        );
        if (step.if !== 'always()') conditional.push(`${f}: step "${step.name ?? '<unnamed>'}"`);
      }
    }
    expect(
      found,
      'no stack teardown found in gco-e2e-ci.yml — this guard would be vacuous',
    ).toContain('gco-e2e-ci.yml');
    expect(
      offenders,
      'a stack teardown keeps named volumes. A fleet runner pair keeps them for the next job, ' +
        'which then starts on another job’s state.',
    ).toEqual([]);
    expect(conditional, 'a stack teardown does not run on a failed or cancelled job').toEqual([]);
  });

  it('negative — the predicates tell a teardown from the word, and a flag from its neighbours', () => {
    const keeps = [
      'pnpm stack:down',
      'pnpm run stack:down',
      'docker compose down',
      'docker compose -f compose.yaml down --remove-orphans',
      'docker-compose down',
      'npm run stack:down',
      // pnpm hands `--` to the script; npm hands over nothing without it.
      'pnpm stack:down -- -v',
      'pnpm stack:down -- --volumes',
      // A flag in front of the script name is pnpm's own, not the script's.
      'pnpm --volumes stack:down',
      'pnpm -v run stack:down',
      // So is one in front of compose's subcommand: `docker compose -v` is not `down -v`.
      'docker compose -v down',
      'docker-compose --volumes down',
      'npm run stack:down -v',
      // The flag must be a word of the teardown command itself.
      'pnpm stack:down # --volumes',
      'pnpm stack:down && echo --volumes',
      'pnpm stack:down || docker volume ls -v',
      'pnpm stack:down --volumes=false',
      'set -e\npnpm stack:down\necho -v',
    ];
    expect(keeps.filter((run) => downCommandsKeepingVolumes(run).length !== 1)).toEqual([]);
    const removes = [
      'pnpm stack:down --volumes',
      'pnpm stack:down -v',
      'pnpm run stack:down --volumes',
      'npm run stack:down -- --volumes',
      'docker compose down --volumes',
      'docker compose -f compose.yaml down -v --remove-orphans',
      'docker-compose down -v',
      'pnpm stack:down \\\n  --volumes',
    ];
    expect(removes.filter((run) => stackDownCommands(run).length !== 1)).toEqual([]);
    expect(removes.filter((run) => downCommandsKeepingVolumes(run).length !== 0)).toEqual([]);
    const notDowns = [
      'pnpm stack:up -- -d --build',
      'docker compose up -d',
      'docker compose ps',
      // The word, not the command.
      'echo "the stack is down"',
      'echo "docker compose down next"',
      '# pnpm stack:down runs below.\ncat .env',
      'cat .env # read before pnpm stack:down',
      'docker volume rm x',
    ];
    expect(notDowns.filter((run) => stackDownCommands(run).length !== 0)).toEqual([]);
  });
});

// ── "Start full stack" is bounded below its job ──
//
// WHAT IT DETECTS: every step named "Start full stack" in a gco-*.yml declares
// `timeout-minutes` as a positive integer literal strictly below its job's. A stack start
// under another step name is not seen.

const START_STACK_STEP = 'Start full stack';

/** The "Start full stack" steps of a workflow whose bound is missing, not an integer, or not below the job's. */
function unboundedStartSteps(file: string, text: string): string[] {
  const wf = parseYaml(text) as {
    jobs?: Record<string, { 'timeout-minutes'?: unknown; steps?: Record<string, unknown>[] }>;
  };
  return Object.entries(wf.jobs ?? {}).flatMap(([id, job]) =>
    (job.steps ?? [])
      .filter((s) => s['name'] === START_STACK_STEP)
      .filter((s) => {
        const step = s['timeout-minutes'];
        const budget = job['timeout-minutes'];
        return !(
          Number.isInteger(step) &&
          Number.isInteger(budget) &&
          (step as number) > 0 &&
          (step as number) < (budget as number)
        );
      })
      .map(
        (s) =>
          `${file}#${id}: step timeout-minutes ${JSON.stringify(s['timeout-minutes'])}, job ${JSON.stringify(job['timeout-minutes'])}`,
      ),
  );
}

describe('gco-e2e-ci — "Start full stack" has a step timeout below the job budget', () => {
  it('every "Start full stack" step in a gco-*.yml reusable declares one', async () => {
    const wfDir = path.join(DEVKIT_ROOT, '.github/workflows');
    const reusables = (await readdir(wfDir)).filter((f) => /^gco-.*\.yml$/.test(f)).sort();
    const found: string[] = [];
    const offenders: string[] = [];
    for (const f of reusables) {
      const text = await readFile(path.join(wfDir, f), 'utf-8');
      if (stackUpSteps(text).some((s) => s.name === START_STACK_STEP)) found.push(f);
      offenders.push(...unboundedStartSteps(f, text));
    }
    expect(found, 'no "Start full stack" step found — this guard would be vacuous').toContain(
      'gco-e2e-ci.yml',
    );
    expect(offenders).toEqual([]);
  });

  it('negative — the predicate rejects a missing, equal, larger or non-integer bound', () => {
    const wf = (step: string, job = '    timeout-minutes: 65') =>
      [
        'jobs:',
        '  e2e:',
        job,
        '    steps:',
        `      - name: ${START_STACK_STEP}`,
        step,
        '        run: pnpm stack:up',
      ]
        .filter(Boolean)
        .join('\n');
    const bad = [
      wf(''),
      wf('        timeout-minutes: 65'),
      wf('        timeout-minutes: 70'),
      wf('        timeout-minutes: 0'),
      wf("        timeout-minutes: '55'"),
      wf('        timeout-minutes: 54.5'),
      wf('        timeout-minutes: ${{ inputs.t }}'),
      wf('        # timeout-minutes: 55'),
      wf('        timeout-minutes: 55', ''),
    ];
    expect(bad.filter((text) => unboundedStartSteps('x.yml', text).length !== 1)).toEqual([]);
    expect(unboundedStartSteps('x.yml', wf('        timeout-minutes: 55'))).toEqual([]);
    expect(unboundedStartSteps('x.yml', wf('        timeout-minutes: 64'))).toEqual([]);
    // Another step's bound is not this step's.
    expect(
      unboundedStartSteps(
        'x.yml',
        wf('') + '\n      - name: Other\n        timeout-minutes: 5\n        run: true\n',
      ),
    ).toHaveLength(1);
    expect(
      unboundedStartSteps('x.yml', 'jobs:\n  a:\n    steps:\n      - run: pnpm lint\n'),
    ).toEqual([]);
  });
});
