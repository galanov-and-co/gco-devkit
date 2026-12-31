/**
 * UNIT — how a release gets its files and is published, EXECUTED against a stub `gh`.
 *
 * release-please cuts a release as a draft where the repository's config says `draft: true`. The upload job
 * (`gco-release-upload-artifacts.yml`) attaches the files, or pushes the image, and publishes the release in its
 * last step. These rows run the shipped step bodies and pin:
 *
 * - `upload-release-assets` attaches the files to a draft and to a release that lacks one, and leaves a complete
 *   release as it is;
 * - the publish step publishes a draft, is green on a release that is published already, and is the job's last step
 *   for every kind of service;
 * - a repeat after the image was pushed finds it by the commit it was built from and builds nothing;
 * - `gco-release.yml` goes red on a release left as a draft, only in a run that cut no release;
 * - `require-release-tag` accepts a tag that is the release of the version being deployed: a commit on `main` that
 *   changes that path to that version in the release-please manifest. Every deploy from a tag runs it in the job all its
 *   other jobs need.
 *
 * WHAT IS NOT. GitHub itself: that a draft's tag exists and that a published draft keeps its files is read on the
 * first real release.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const UPLOAD = '.github/workflows/gco-release-upload-artifacts.yml';
const RELEASE = '.github/workflows/gco-release.yml';
const UPLOAD_ACTION = '.github/actions/upload-release-assets/action.yml';
const RELEASE_TAG_ACTION = '.github/actions/require-release-tag/action.yml';
const RELEASE_TAG = 'galanov-and-co/gco-devkit/.github/actions/require-release-tag@v1';
const TAG = 'worker-api-v1.2.0';

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
}
interface Release {
  tagName: string;
  isDraft: boolean;
  assets: { name: string; state: string }[];
}

function readYaml<T>(rel: string): T {
  return parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;
}
const jobSteps = (rel: string, job: string): Step[] =>
  readYaml<{ jobs: Record<string, { steps: Step[] }> }>(rel).jobs[job]!.steps;
const actionSteps = (rel: string): Step[] => readYaml<{ runs: { steps: Step[] } }>(rel).runs.steps;

function find(steps: Step[], name: string): Step & { run: string } {
  const step = steps.find((s) => s.name === name);
  if (step?.run === undefined) throw new Error(`no "${name}" step with a run body`);
  return step as Step & { run: string };
}

/**
 * `gh release view|upload|edit` over one release kept in release.json, and `gh api` over api.json, or for a file's
 * contents over files.json by commit; `docker buildx imagetools inspect` over image.json. What is missing is a 404.
 * Every call is logged.
 */
const STUB = `#!/usr/bin/env bash
set -euo pipefail
echo "$(basename "$0") $*" >> "$STUB_DIR/calls.log"
if [[ "$(basename "$0")" == docker ]]; then
  [[ -f "$STUB_DIR/image.json" ]] || { echo "ERROR: $4: not found" >&2; exit 1; }
  cat "$STUB_DIR/image.json"; exit 0
fi
filter=. args=()
while (($#)); do
  case "$1" in --jq) filter=$2; shift ;; *) args+=("$1") ;; esac
  shift
done
set -- "\${args[@]}"
if [[ "$1" == api && "$2" == */contents/* ]]; then
  jq -e --arg at "\${2##*/contents/}" '.[$at] // empty' "$STUB_DIR/files.json" || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
  exit 0
fi
if [[ "$1" == api ]]; then jq -r "$filter" "$STUB_DIR/api.json"; exit 0; fi
release="$STUB_DIR/release.json"
[[ -f "$release" && "$(jq -r .tagName "$release")" == "$3" ]] || { echo "release not found" >&2; exit 1; }
case "$2" in
  view) jq -r "$filter" "$release" ;;
  edit) [[ "$4" == --draft=false ]]; jq '.isDraft = false' "$release" > "$release.new"; mv "$release.new" "$release" ;;
  upload)
    shift 3
    for file in "$@"; do
      [[ "$file" == --clobber ]] && continue
      jq --arg n "$file" '.assets |= (map(select(.name != $n)) + [{name: $n, state: "uploaded"}])' "$release" > "$release.new"
      mv "$release.new" "$release"
    done ;;
esac
`;

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface World {
  release?: Release;
  api?: unknown;
  image?: unknown;
  /** The contents API: `<file>?ref=<commit>` to the file's JSON. */
  contents?: Record<string, unknown>;
  files?: string[];
}

function run(script: string, env: Record<string, string>, world: World) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-release-publish-'));
  scratch.push(dir);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  for (const tool of ['gh', 'docker']) {
    writeFileSync(path.join(bin, tool), STUB);
    chmodSync(path.join(bin, tool), 0o755);
  }
  for (const key of ['release', 'api', 'image'] as const) {
    if (world[key] !== undefined) writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(world[key]));
  }
  writeFileSync(path.join(dir, 'files.json'), JSON.stringify(world.contents ?? {}));
  for (const file of world.files ?? []) writeFileSync(path.join(dir, file), 'x');
  const output = path.join(dir, 'output');
  writeFileSync(output, '');
  // As the runner starts a `run:` step: `bash -e`.
  const r = spawnSync('bash', ['--noprofile', '--norc', '-e', '-c', script], {
    cwd: dir,
    encoding: 'utf-8',
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, STUB_DIR: dir, GITHUB_OUTPUT: output, ...env },
  });
  const releaseFile = path.join(dir, 'release.json');
  const calls = path.join(dir, 'calls.log');
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    outputs: readFileSync(output, 'utf-8'),
    release: existsSync(releaseFile) ? (JSON.parse(readFileSync(releaseFile, 'utf-8')) as Release) : undefined,
    calls: existsSync(calls) ? readFileSync(calls, 'utf-8').trim().split('\n') : [],
  };
}

const FILES = [
  'scope-api-1.2.0.tar.gz',
  'scope-api-1.2.0.tar.gz.sha256',
  'scope-api-latest.tar.gz',
  'scope-api-latest.tar.gz.sha256',
  'release-manifest.json',
];
const uploaded = (names: string[]) => names.map((name) => ({ name, state: 'uploaded' }));

describe('upload-release-assets', () => {
  const script = find(actionSteps(UPLOAD_ACTION), 'Upload build artifacts to release').run;
  const upload = (release: Release | undefined, files = FILES) =>
    run(script, { RELEASE_TAG: TAG, PACKAGE_NAME: '@scope/api', VERSION: '1.2.0' }, { release, files });
  const uploads = (r: { calls: string[] }) => r.calls.filter((c) => c.startsWith('gh release upload'));

  it.each([
    ['a draft without files', true, []],
    ['a draft an earlier run filled', true, uploaded(FILES)],
    ['a release without files', false, []],
    ['a release that lacks one file', false, uploaded(FILES.slice(1))],
    ['a release with a file whose upload broke off', false, [...uploaded(FILES.slice(1)), { name: FILES[0]!, state: 'starter' }]],
  ])('attaches all files to %s', (_label, isDraft, assets) => {
    const r = upload({ tagName: TAG, isDraft, assets });
    expect(r.status, r.out).toBe(0);
    expect(uploads(r)).toEqual([`gh release upload ${TAG} ${FILES.join(' ')} --clobber`]);
    expect(r.release?.isDraft, 'publishing is the job’s last step, not the upload’s').toBe(isDraft);
    expect(r.outputs).toBe('upload-success=true\n');
  });

  it('leaves a complete release as it is, and is green', () => {
    const r = upload({ tagName: TAG, isDraft: false, assets: uploaded([...FILES, 'notes.txt']) });
    expect(r.status, r.out).toBe(0);
    expect(uploads(r)).toEqual([]);
    expect(r.out).toContain(`${TAG} is published with all its files`);
    expect(r.outputs).toBe('upload-success=true\n');
  });

  it('is red without a release, and with a file missing on disk', () => {
    expect(upload(undefined).status).toBe(1);
    const r = upload({ tagName: TAG, isDraft: true, assets: [] }, FILES.slice(1));
    expect(r.status).toBe(1);
    expect(uploads(r)).toEqual([]);
  });
});

describe('Publish the release', () => {
  const steps = jobSteps(UPLOAD, 'upload');
  const step = find(steps, 'Publish the release');
  const publish = (release?: Release) => run(step.run, { TAG }, { release });

  it('is the last step of the upload job, for every kind of service', () => {
    expect(steps.at(-1)).toBe(step);
    expect(step.if).toBeUndefined();
    expect(step.env).toEqual({
      GH_TOKEN: '${{ secrets.GITHUB_TOKEN }}',
      GH_REPO: '${{ github.repository }}',
      TAG: '${{ steps.meta.outputs.tag }}',
    });
  });

  it('publishes a draft and keeps its files', () => {
    const r = publish({ tagName: TAG, isDraft: true, assets: uploaded(FILES) });
    expect(r.status, r.out).toBe(0);
    expect(r.release).toEqual({ tagName: TAG, isDraft: false, assets: uploaded(FILES) });
  });

  it('changes nothing on a release that is published already', () => {
    const r = publish({ tagName: TAG, isDraft: false, assets: [] });
    expect(r.status, r.out).toBe(0);
    expect(r.calls.filter((c) => c.startsWith('gh release edit'))).toEqual([]);
  });

  it('is red when there is no release', () => {
    expect(publish().status).toBe(1);
  });
});

describe('a repeat after the image was pushed', () => {
  const steps = jobSteps(UPLOAD, 'upload');
  const step = find(steps, 'Look for the image of an earlier attempt');
  const SHA = 'a'.repeat(40);
  const config = (arch: string, sha?: string) => ({
    os: 'linux',
    architecture: arch,
    rootfs: { type: 'layers' },
    config: sha === undefined ? {} : { Labels: { 'org.opencontainers.image.revision': sha } },
  });
  const look = (image: unknown, platforms = 'linux/amd64, linux/arm64') =>
    run(
      step.run,
      { IMAGE: 'ghcr.io/o/r/api', VERSION: '1.2.0', PLATFORMS: platforms, GITHUB_SHA: SHA },
      { image },
    );

  it.each([
    ['each platform', { 'linux/amd64': config('amd64', SHA), 'linux/arm64': config('arm64', SHA) }, undefined],
    ['its only platform', config('arm64', SHA), 'linux/arm64'],
  ])('finds the image when %s was built from this commit', (_label, image, platforms) => {
    const r = look(image, platforms);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe('pushed=true\n');
  });

  it.each([
    ['there is none', undefined],
    ['it carries no commit', { 'linux/amd64': config('amd64'), 'linux/arm64': config('arm64') }],
    ['one platform was built from another commit', { 'linux/amd64': config('amd64', SHA), 'linux/arm64': config('arm64', 'b'.repeat(40)) }],
    ['it lacks a platform', { 'linux/amd64': config('amd64', SHA) }],
  ])('leaves the publish to publish-image, which refuses an existing tag, when %s', (_label, image) => {
    const r = look(image);
    expect(r.status, r.out).toBe(0);
    expect(r.outputs).toBe('');
  });

  it('gates both image publishes, which write the label it reads', () => {
    const publishes = steps.filter((s) => s.uses?.includes('/actions/publish-image@'));
    expect(publishes.map((s) => s.if)).toEqual(
      ['go', 'postgres'].map((type) => `steps.type.outputs.type == '${type}' && steps.image.outputs.pushed != 'true'`),
    );
    for (const publish of publishes) {
      expect(steps.indexOf(publish)).toBeGreaterThan(steps.indexOf(step));
      expect(publish.with?.['labels']).toBe('org.opencontainers.image.revision=${{ github.sha }}');
    }
    expect(step.id).toBe('image');
  });
});

describe('a release left as a draft', () => {
  const steps = jobSteps(RELEASE, 'release-please');
  const step = find(steps, 'Refuse a release left as a draft');
  const BOT = 'gco-bot[bot]';
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const draft = (over: object = {}) => ({
    tag_name: TAG,
    draft: true,
    author: { login: BOT },
    created_at: ago(600),
    updated_at: ago(90),
    html_url: 'https://example.com/release',
    ...over,
  });
  const check = (releases: unknown[], minAge = '3600') =>
    run(step.run, { AUTHOR: BOT, MIN_AGE: minAge, GITHUB_REPOSITORY: 'o/r' }, { api: releases });

  it('is looked for last, only when the run cut no release: a red job skips the upload jobs', () => {
    expect(steps.at(-1)).toBe(step);
    expect(step.if).toBe("steps.release.outputs.releases_created != 'true'");
  });

  it('waits an hour in a first attempt, and not at all in a repeat', () => {
    expect(step.env?.['MIN_AGE']).toBe("${{ github.run_attempt == 1 && '3600' || '0' }}");
    expect(check([draft({ updated_at: ago(20) })]).status).toBe(0);
    expect(check([draft({ updated_at: ago(20) })], '0').status).toBe(1);
  });

  it('counts the hour from the last change, or from the commit where GitHub gives none', () => {
    expect(check([draft({ created_at: ago(20), updated_at: null })]).status).toBe(0);
    expect(check([draft({ created_at: ago(90), updated_at: null })]).status).toBe(1);
  });

  it('is red naming each one and how to finish it', () => {
    const r = check([draft(), draft({ tag_name: 'web-v2.0.0' }), draft({ tag_name: 'old-v1.0.0', draft: false })]);
    expect(r.status).toBe(1);
    expect(r.out).toContain(TAG);
    expect(r.out).toContain('web-v2.0.0');
    expect(r.out).not.toContain('old-v1.0.0');
    expect(r.out).toContain('Re-run the failed jobs of the release run that cut it');
  });

  it('is green without one, and leaves a person’s draft alone', () => {
    expect(check([]).status).toBe(0);
    expect(check([draft({ author: { login: 'someone' } })]).status).toBe(0);
  });
});

describe('require-release-tag', () => {
  const step = find(actionSteps(RELEASE_TAG_ACTION), 'Require the release of that version');
  const PATH = 'edge/workers/api';
  const sha = (digit: string) => digit.repeat(40);
  const [START, FIRST, WORK, SECOND] = [sha('1'), sha('2'), sha('3'), sha('4')];
  /** `main`, oldest first: the package is added, released as 1.2.0, worked on, and released as 1.3.0. */
  const MAIN: [string, Record<string, string>][] = [
    [sha('0'), { website: '1.2.0' }],
    [START, { website: '1.2.0', [PATH]: '0.0.0' }],
    [FIRST, { website: '1.2.0', [PATH]: '1.2.0' }],
    [WORK, { website: '1.2.0', [PATH]: '1.2.0' }],
    [SECOND, { website: '1.2.0', [PATH]: '1.3.0' }],
  ];
  const contents = Object.fromEntries(MAIN.map(([commit, held]) => [`.release-please-manifest.json?ref=${commit}`, held]));
  interface Asked {
    status?: string;
    path?: string;
    files?: Record<string, unknown>;
    /** Whether GitHub answers how the tag stands to `main`. */
    compares?: boolean;
  }
  const check = (
    commit: string,
    version: string,
    { status = 'behind', path: service = PATH, files = contents, compares = true }: Asked = {},
  ) =>
    run(
      step.run,
      { TAG: `worker-api-v${version}`, SERVICE_PATH: service, VERSION: version, GITHUB_REPOSITORY: 'o/r' },
      {
        api: compares
          ? {
              status,
              merge_base_commit: { sha: commit, parents: [{ sha: MAIN[MAIN.findIndex(([c]) => c === commit) - 1]![0] }] },
            }
          : undefined,
        contents: files,
      },
    );

  it.each([
    ['the first release', FIRST, '1.2.0', 'behind'],
    ['the newest release', SECOND, '1.3.0', 'identical'],
  ])('accepts %s, asking for the tag by its full name', (_label, commit, version, status) => {
    const r = check(commit, version, { status });
    expect(r.status, r.out).toBe(0);
    expect(r.calls[0]).toContain(`gh api repos/o/r/compare/refs/heads/main...refs/tags/worker-api-v${version} `);
  });

  it.each([
    ['holds another version', WORK, '1.3.0', PATH, 'from 1.2.0 to 1.2.0'],
    ['holds that version since an earlier commit', WORK, '1.2.0', PATH, 'from 1.2.0 to 1.2.0'],
    ['has no version for that path', FIRST, '1.2.0', 'edge/workers/other', 'from none to none'],
    ['releases another package', FIRST, '1.2.0', 'website', 'from 1.2.0 to 1.2.0'],
  ])('refuses a tag whose commit %s', (_label, commit, version, service, change) => {
    const r = check(commit, version, { path: service });
    expect(r.status).toBe(1);
    expect(r.out).toContain(`::error::worker-api-v${version} is not the release of ${service} ${version}: `);
    expect(r.out).toContain(`goes ${change}. Nothing was deployed.`);
  });

  it('says how to go on when the package had no entry before', () => {
    const r = check(START, '0.0.0');
    expect(r.status).toBe(1);
    expect(r.out).toContain(
      `::error::worker-api-v0.0.0 can't be deployed: ${PATH} had no entry in .release-please-manifest.json before this release. Release it once more. Nothing was deployed.`,
    );
  });

  it.each([
    ['whether the tag is on main', { compares: false }],
    ['the version at the tag', { files: {} }],
    ['the version before it', { files: { [`.release-please-manifest.json?ref=${FIRST}`]: { [PATH]: '1.2.0' } } }],
  ])('says that nothing was deployed when GitHub does not tell %s', (label, world) => {
    const r = check(FIRST, '1.2.0', world);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`::error::GitHub didn't say ${label}, see above. Nothing was deployed.`);
  });

  it.each(['ahead', 'diverged', ''])('refuses a tag that is not on main (%s)', (status) => {
    const r = check(FIRST, '1.2.0', { status });
    expect(r.status).toBe(1);
    expect(r.out).toContain(`::error::${TAG} is not on main`);
    expect(r.calls).toHaveLength(1);
  });

  it.each([
    [
      '.github/workflows/gco-workers-deploy.yml',
      'validate',
      { tag: '${{ steps.meta.outputs.tag }}', 'service-path': '${{ inputs.service-path }}', version: '${{ inputs.version }}' },
    ],
    [
      '.github/workflows/gco-website-deploy-production.yml',
      'validate-inputs',
      { tag: '${{ inputs.release_tag }}', 'service-path': '${{ inputs.website-path }}', version: '${{ steps.validate.outputs.version }}' },
    ],
    [
      '.github/workflows/gco-website-deploy-staging.yml',
      'validate-inputs',
      { tag: '${{ steps.validate.outputs.tag-name }}', 'service-path': '${{ inputs.website-path }}', version: '${{ steps.validate.outputs.version }}' },
    ],
  ])('%s runs it in %s, which every other job needs', (rel, first, inputs) => {
    const { jobs } = readYaml<{ jobs: Record<string, { needs?: string | string[]; steps: Step[] }> }>(rel);
    expect(jobs[first]!.steps.at(-1)).toEqual({ name: 'Require the release of that version', uses: RELEASE_TAG, with: inputs });
    for (const [id, job] of Object.entries(jobs)) {
      if (id !== first) expect([job.needs].flat(), id).toContain(first);
    }
  });
});
