/**
 * UNIT — the frontend production deploy grades a release tag against the
 * RELEASE-PLEASE COMPONENT, and builds the archive stem from the PACKAGE NAME.
 *
 * WHY THIS FILE EXISTS. `portfolio/rules/devops/cicd.md` §1 declares two
 * different names, from two different files:
 *
 *     release tag  = <release-please `component`>-v<version>
 *     archive name = <package.json `.name`>-<version>.tar.gz
 *
 * `gco-frontend-deploy-production.yml` conflated them. It read
 * `jq -r .name <frontend>/package.json`, split the tag on `-v`, and refused the
 * deploy unless the two were equal — then reused the TAG's half as the archive
 * stem. Both halves are wrong, and they are wrong in a way no repository can
 * configure around:
 *
 *   1. `create-gco-app` emits a frontend named `@frontend/<component>` against a
 *      release-please component of `<component>`, so on EVERY scaffolded project
 *      the equality is unsatisfiable by construction. The scaffolded caller's own
 *      `release_tag` example is `<componentName>-v1.3.0` — the component form the
 *      reusable then rejects.
 *   2. `gco-release-upload-artifacts.yml` names the asset from `package.json`
 *      `.name`. Deriving the stem from the tag looks for an asset the uploader
 *      never wrote whenever the two names differ.
 *
 * Measured: galanov-and-co/gco-iam#168. `Frontend - Deploy Production` had never
 * succeeded in gco-iam — run 33157831962 died at `Validate Frontend Release` with
 * "Release tag does not match frontend package name" for `frontend-v2.0.0`
 * against the package `frontend-template` — which is why
 * `gco-iam-frontend-production` had never existed on the Cloudflare account.
 * `gco-frontend-deploy-staging.yml` reads each name from its own source and has
 * always deployed; the fix makes production mirror it.
 *
 * WHY `.unit.test.ts`. Every assertion reads `DEVKIT_ROOT` or runs a bash
 * one-liner; nothing here generates, installs or reads a scaffold, so per
 * `devkit/how-to/update-acceptance-suite.md` it is not a T1 acceptance test and
 * belongs where the default `pnpm test` gates it on every PR.
 * `harness/devkit-root.js` is imported DIRECTLY rather than through
 * `harness/index.js`, which would install process-level signal handlers at import
 * time.
 *
 * NON-VACUITY. A positive without a negative is the shape this suite exists to
 * catch, so the tag predicate is not merely read out of the YAML — it is RUN, as
 * bash, over the real gco-iam names and over the names the scaffolder templates
 * actually emit (parsed from the `.eta` files, not restated here), in both the
 * fixed and the pre-fix form. The pre-fix form must REJECT what the fixed one
 * accepts, or the guard proves nothing.
 */

import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const PRODUCTION_DEPLOY = '.github/workflows/gco-frontend-deploy-production.yml';
const STAGING_DEPLOY = '.github/workflows/gco-frontend-deploy-staging.yml';
const UPLOAD_ARTIFACTS = '.github/workflows/gco-release-upload-artifacts.yml';
const FRONTEND_PKG_TEMPLATE = 'tools/create-gco-app/templates/components/frontend/package.json.eta';
const PROD_CALLER_TEMPLATE =
  'tools/create-gco-app/templates/.github/workflows/frontend/deploy-production.yml.eta';

/** The component lookup, in the exact spelling both deploy reusables use. */
const COMPONENT_LOOKUP = `jq -r '.packages["'"$FRONTEND_PATH"'"].component' .github/release-please-config.json`;

/** The manifest-name lookup, in the exact spelling both deploy reusables use. */
const PACKAGE_NAME_LOOKUP = `jq -r '.name' "$FRONTEND_PATH/package.json"`;

/**
 * The defect, detected by its OUTCOME rather than by one spelling of it: anything
 * measured for inequality against the manifest name.
 *
 * The pre-fix line assigned the tag's split half to an intermediate first
 * (`PACKAGE_NAME=${RELEASE_TAG%-v*}` … `[[ "$PACKAGE_NAME" != "$FRONTEND_NAME" ]]`),
 * so a pattern written around `RELEASE_TAG` would have missed the very line it
 * exists to catch. Under the fix `FRONTEND_NAME` is echoed and written to the
 * `package-name` output and compared to nothing — comparing it at all is the
 * regression.
 */
const COMPARES_AGAINST_MANIFEST_NAME_RE = /(!=|==)\s*"?\$\{?FRONTEND_NAME\}?"?/;

async function readDevkit(rel: string): Promise<string> {
  return readFile(path.join(DEVKIT_ROOT, rel), 'utf-8');
}

/**
 * Run one tag-acceptance predicate as bash and report whether it ACCEPTS.
 *
 * `expected` is whichever name the workflow compares the tag's component against
 * — the release-please component under the fix, the manifest name before it. The
 * split itself (`${TAG%-v*}`) is identical in both, which is the point: the
 * defect was never the parse, it was what the parse was measured against.
 */
function tagAccepts(tag: string, expected: string): boolean {
  const status = execFileSync(
    'bash',
    [
      '-c',
      'TAG="$1"; EXPECTED="$2"; ' +
        'if [[ ! "$TAG" =~ ^[a-zA-Z0-9._-]+-v[0-9]+\\.[0-9]+\\.[0-9]+(-[a-zA-Z0-9.-]+)?$ ]]; then printf no; exit 0; fi; ' +
        'if [[ "${TAG%-v*}" != "$EXPECTED" ]]; then printf no; exit 0; fi; printf yes',
      'bash',
      tag,
      expected,
    ],
    { encoding: 'utf-8' },
  );
  return status === 'yes';
}

/** The frontend package name `create-gco-app` writes, read from the template itself. */
async function scaffoldedPackageName(componentName: string): Promise<string> {
  const eta = await readDevkit(FRONTEND_PKG_TEMPLATE);
  const nameLine = /"name":\s*"([^"]+)"/.exec(eta)?.[1];
  expect(nameLine, `${FRONTEND_PKG_TEMPLATE} declares no "name" field`).toBeDefined();
  return nameLine!.replace(/<%=\s*it\.componentName\s*%>/g, componentName);
}

describe('devkit CI — the frontend production deploy resolves the tag from the component', () => {
  it('reads the expected tag component from release-please-config.json', async () => {
    const text = await readDevkit(PRODUCTION_DEPLOY);
    expect(
      text.includes(COMPONENT_LOOKUP),
      `${PRODUCTION_DEPLOY} never reads the release-please component, so it cannot know ` +
        'which tags are releases of this frontend',
    ).toBe(true);
  });

  it('never compares the release tag against the package.json name', async () => {
    const text = await readDevkit(PRODUCTION_DEPLOY);
    const offending = text
      .split('\n')
      .map((line, i) => [i + 1, line] as const)
      .filter(([, line]) => COMPARES_AGAINST_MANIFEST_NAME_RE.test(line))
      .map(([n, line]) => `${PRODUCTION_DEPLOY}:${n}: ${line.trim()}`);
    expect(
      offending,
      'the release tag is graded against the package.json name — unsatisfiable on every ' +
        'scaffolded repo, where the name is @frontend/<component> and the component is <component>',
    ).toEqual([]);
  });

  it('emits the MANIFEST name as `package-name`, which downstream turns into the archive stem', async () => {
    const text = await readDevkit(PRODUCTION_DEPLOY);
    expect(
      text.includes(PACKAGE_NAME_LOOKUP),
      `${PRODUCTION_DEPLOY} never reads ${'`.name`'} from the frontend manifest, so its archive ` +
        'stem cannot match what the uploader wrote',
    ).toBe(true);
    expect(
      text.includes('echo "package-name=$FRONTEND_NAME" >> $GITHUB_OUTPUT'),
      `${PRODUCTION_DEPLOY} publishes a ${'`package-name`'} output that is not the manifest name`,
    ).toBe(true);
  });

  it('resolves both names from the same sources staging and the uploader use', async () => {
    const staging = await readDevkit(STAGING_DEPLOY);
    const upload = await readDevkit(UPLOAD_ARTIFACTS);
    // Staging is the reference implementation — it has always deployed.
    expect(staging.includes(COMPONENT_LOOKUP)).toBe(true);
    expect(staging.includes(PACKAGE_NAME_LOOKUP)).toBe(true);
    // And the uploader is what actually named the asset on the release. It walks
    // every component type, so its path variable is `SERVICE_PATH`, not
    // `FRONTEND_PATH` — match the lookup, not the caller's spelling of the path.
    expect(
      /jq -r '\.name' "\$[A-Z_]+\/package\.json"/.test(upload),
      `${UPLOAD_ARTIFACTS} no longer names the archive from the manifest — the production ` +
        'deploy derives its stem from that assumption and this guard is now stale',
    ).toBe(true);
  });
});

describe('the predicate itself — run, not read', () => {
  it('accepts the gco-iam release the pre-fix comparison refused', () => {
    // gco-iam: component `frontend`, package `frontend-template`, tag `frontend-v2.0.0`.
    expect(tagAccepts('frontend-v2.0.0', 'frontend')).toBe(true);
    // NEGATIVE — the same tag against the manifest name is what run 33157831962 ran.
    expect(tagAccepts('frontend-v2.0.0', 'frontend-template')).toBe(false);
  });

  it('accepts what the scaffolder emits, which the pre-fix comparison could never accept', async () => {
    const component = 'web';
    const packageName = await scaffoldedPackageName(component);
    // Guard the guard: if the template ever names the package after the bare
    // component, the two sources coincide and this row proves nothing.
    expect(
      packageName,
      `${FRONTEND_PKG_TEMPLATE} now names the package exactly after the component — this ` +
        'row can no longer distinguish the fixed predicate from the pre-fix one',
    ).not.toBe(component);

    expect(tagAccepts(`${component}-v1.0.0`, component)).toBe(true);
    expect(tagAccepts(`${component}-v1.0.0`, packageName)).toBe(false);
  });

  it('still refuses a tag belonging to a different component, and a malformed one', () => {
    expect(tagAccepts('workers-iam-v2.0.0', 'frontend')).toBe(false);
    expect(tagAccepts('frontend-2.0.0', 'frontend')).toBe(false);
    expect(tagAccepts('frontend-v2.0', 'frontend')).toBe(false);
    // A prerelease tag is well-formed and must still be accepted.
    expect(tagAccepts('frontend-v2.0.0-rc.1', 'frontend')).toBe(true);
  });

  it('negative — the detector flags the PRE-FIX comparison and clears the fixed one', () => {
    // The line run 33157831962 actually executed, verbatim.
    expect(
      COMPARES_AGAINST_MANIFEST_NAME_RE.test('          if [[ "$PACKAGE_NAME" != "$FRONTEND_NAME" ]]; then'),
    ).toBe(true);
    // …and the respellings that would reintroduce it.
    expect(
      COMPARES_AGAINST_MANIFEST_NAME_RE.test('if [[ "${RELEASE_TAG%-v*}" != "${FRONTEND_NAME}" ]]; then'),
    ).toBe(true);
    expect(COMPARES_AGAINST_MANIFEST_NAME_RE.test('[[ $TAG_COMPONENT == $FRONTEND_NAME ]]')).toBe(true);
    // The fixed comparison, and the two lines that legitimately still carry the
    // manifest name, are not flagged.
    expect(
      COMPARES_AGAINST_MANIFEST_NAME_RE.test('if [[ "$TAG_COMPONENT" != "$FRONTEND_COMPONENT" ]]; then'),
    ).toBe(false);
    expect(
      COMPARES_AGAINST_MANIFEST_NAME_RE.test('echo "package-name=$FRONTEND_NAME" >> $GITHUB_OUTPUT'),
    ).toBe(false);
    expect(COMPARES_AGAINST_MANIFEST_NAME_RE.test('echo "Frontend package: $FRONTEND_NAME"')).toBe(
      false,
    );
  });

  it('the scaffolded caller documents the component form the reusable now accepts', async () => {
    const caller = await readDevkit(PROD_CALLER_TEMPLATE);
    expect(
      caller.includes('<%= it.componentName %>-v1.3.0'),
      `${PROD_CALLER_TEMPLATE} no longer offers a component-form release_tag example — the ` +
        'caller and the reusable have drifted apart again',
    ).toBe(true);
  });
});
