/**
 * UNIT — R13 image publishing (hub host plan 6.6, 6.7), EXECUTED against a stub registry.
 *
 * WHAT IS PINNED.
 *   - `.github/actions/publish-image/publish-image.sh`, run under real bash with `docker` stubbed by a
 *     file-backed registry: an existing exact tag is refused by name before anything is pushed, an
 *     unreadable tag stops the publish instead of reading as absent, per-platform tags without the
 *     exact tag are refused as a partial publish with the recovery, the join tags each platform's
 *     digest <version>-<arch> and writes the exact tag last, and a moving tag is read back at the
 *     digest it was moved to.
 *   - The composite's plan step, pulled out of `action.yml` and run: the exact tags it refuses are
 *     `<version>` and `<version>-<arch>` per platform, and a platform it cannot build or a moving tag
 *     that is also an exact tag is refused.
 *   - The composite's build steps (one per platform, pushed by digest with no tag, provenance and
 *     SBOM off, no Actions cache) and that both devkit publishers push only through it.
 *   - The composite's verify step, run with the shipped `verify-image-platform.sh`: it reads the
 *     pushed `<image>:<version>` once per `platforms:` entry and fails the publish when one is absent.
 *     The guard's own cases live in `devkit-verify-image-platform.unit.test.ts`.
 *   - `gco-release-upload-artifacts.yml`'s detect and metadata steps, run against fixture trees: a
 *     `server/postgres/<db>` path is a database package even with a `package.json`, and its image is
 *     `{repo}/postgres-<db>` at the release-please manifest's version.
 *
 * WHAT IS NOT. The registry: real GHCR behaviour is read after merge, by the DoD 6.7 re-runs (a
 * re-run on an existing exact tag is red naming it; the moving tag reads one digest before and
 * after). `docker buildx imagetools inspect` printing `ERROR: <ref>: not found` with exit 1 for an
 * absent tag is the shape the stub copies (read 2026-10-16 against docker.io and ghcr.io).
 *
 * WHY `.unit.test.ts`. It reads `DEVKIT_ROOT` and runs bash in a tmpdir; it generates no scaffold.
 */

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const ACTION_DIR = path.join(DEVKIT_ROOT, '.github/actions/publish-image');
const SCRIPT = path.join(ACTION_DIR, 'publish-image.sh');
const ACTION_YML = '.github/actions/publish-image/action.yml';
const PUBLISH_DOCKER = '.github/workflows/gco-publish-docker.yml';
const UPLOAD_ARTIFACTS = '.github/workflows/gco-release-upload-artifacts.yml';
const COMPOSITE = 'galanov-and-co/gco-devkit/.github/actions/publish-image@v1';
const IMAGE = 'ghcr.io/galanov-and-co/vrt-runner';

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, unknown>;
}

function readYaml<T>(rel: string): T {
  return parseYaml(readFileSync(path.join(DEVKIT_ROOT, rel), 'utf-8')) as T;
}

function compositeSteps(): Step[] {
  return readYaml<{ runs: { steps: Step[] } }>(ACTION_YML).runs.steps;
}

function jobSteps(rel: string, jobId: string): Step[] {
  const steps = readYaml<{ jobs: Record<string, { steps?: Step[] }> }>(rel).jobs[jobId]?.steps;
  if (steps === undefined) throw new Error(`${rel} has no job ${jobId} with steps`);
  return steps;
}

function runBody(steps: Step[], id: string, where: string): string {
  const run = steps.find((s) => s.id === id)?.run;
  if (typeof run !== 'string' || run.trim() === '')
    throw new Error(`${where} has no step ${id} with a run body`);
  return run;
}

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeScratch(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-publish-image-'));
  scratch.push(dir);
  return dir;
}

/**
 * A `docker` that answers `buildx imagetools inspect|create` from a directory: one file per tag,
 * holding its digest. Every call is logged. `STUB_UNREADABLE` names a ref whose read fails as an
 * auth error does; `STUB_DRIFT=1` makes a create write a digest other than the one asked for.
 * `manifest inspect --verbose <ref>` prints `STUB_MANIFEST`, the platform guard's read.
 */
const DOCKER_STUB = `#!/usr/bin/env bash
set -euo pipefail
echo "docker $*" >> "$STUB_DIR/calls.log"
enc() { printf '%s' "$1" | tr '/:@' '___'; }
if [[ "$1 $2 $3" == "manifest inspect --verbose" ]]; then printf '%s\\n' "$STUB_MANIFEST"; exit 0; fi
[[ "$1 $2" == "buildx imagetools" ]] || { echo "stub: unexpected docker $*" >&2; exit 2; }
case "$3" in
  inspect)
    ref=$4
    if [[ "\${STUB_UNREADABLE:-}" == "$ref" ]]; then
      echo "ERROR: failed to authorize: unexpected status 401 Unauthorized" >&2; exit 1
    fi
    if [[ "$ref" == *@sha256:* ]]; then d=\${ref#*@}
    elif [[ -f "$STUB_DIR/tags/$(enc "$ref")" ]]; then d=$(cat "$STUB_DIR/tags/$(enc "$ref")")
    else echo "ERROR: $ref: not found" >&2; exit 1
    fi
    printf '{"mediaType":"application/vnd.oci.image.index.v1+json","digest":"%s","size":1}\\n' "$d"
    ;;
  create)
    shift 3
    [[ "$1" == "--prefer-index=false" ]] && shift
    [[ "$1" == "--tag" ]] || { echo "stub: create without --tag" >&2; exit 2; }
    tag=$2; shift 2
    if (( $# == 1 )); then
      d=\${1#*@}
    else
      d="sha256:index-$(printf '%s ' "$@" | cksum | cut -d' ' -f1)"
    fi
    [[ "\${STUB_DRIFT:-}" == 1 ]] && d="sha256:drifted"
    mkdir -p "$STUB_DIR/tags"
    printf '%s' "$d" > "$STUB_DIR/tags/$(enc "$tag")"
    ;;
  *) echo "stub: unexpected imagetools $3" >&2; exit 2 ;;
esac
`;

interface Registry {
  readonly dir: string;
  readonly env: Record<string, string>;
  tag(ref: string, digest: string): void;
  read(ref: string): string | undefined;
  calls(): string[];
}

function registry(): Registry {
  const dir = makeScratch();
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  mkdirSync(path.join(dir, 'tags'));
  writeFileSync(path.join(bin, 'docker'), DOCKER_STUB);
  chmodSync(path.join(bin, 'docker'), 0o755);
  const enc = (ref: string): string => ref.replace(/[/:@]/g, '_');
  return {
    dir,
    env: { STUB_DIR: dir, PATH: `${bin}:${process.env['PATH'] ?? ''}` },
    tag: (ref, digest) => writeFileSync(path.join(dir, 'tags', enc(ref)), digest),
    read: (ref) => {
      const f = path.join(dir, 'tags', enc(ref));
      return existsSync(f) ? readFileSync(f, 'utf-8') : undefined;
    },
    calls: () => {
      const f = path.join(dir, 'calls.log');
      return existsSync(f) ? readFileSync(f, 'utf-8').trim().split('\n') : [];
    },
  };
}

function bash(
  args: string[],
  env: Record<string, string>,
  cwd?: string,
): { status: number; stdout: string; stderr: string } {
  const r = spawnSync('bash', args, { encoding: 'utf-8', env: { ...process.env, ...env }, cwd });
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

describe('publish-image.sh refuse', () => {
  it('passes when no exact tag exists, reading each and pushing nothing', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'refuse', IMAGE, 'v1.2.3', 'v1.2.3-amd64', 'v1.2.3-arm64'], reg.env);
    expect(r.status, r.stderr).toBe(0);
    expect(reg.calls()).toEqual(
      ['v1.2.3', 'v1.2.3-amd64', 'v1.2.3-arm64'].map(
        (t) => `docker buildx imagetools inspect ${IMAGE}:${t} --format {{json .Manifest}}`,
      ),
    );
  });

  it('is red naming the existing tag and its digest, and pushes nothing', () => {
    const reg = registry();
    reg.tag(`${IMAGE}:v1.2.3`, 'sha256:index');
    reg.tag(`${IMAGE}:v1.2.3-arm64`, 'sha256:old');
    const r = bash([SCRIPT, 'refuse', IMAGE, 'v1.2.3', 'v1.2.3-amd64', 'v1.2.3-arm64'], reg.env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `::error::refusing to publish: an exact tag is never pushed twice, and these exist: ${IMAGE}:v1.2.3 (sha256:index) ${IMAGE}:v1.2.3-arm64 (sha256:old)`,
    );
    expect(reg.calls().filter((c) => c.includes(' create '))).toEqual([]);
  });

  it('names a partial publish, per-platform tags without the exact tag, and its recovery', () => {
    const reg = registry();
    reg.tag(`${IMAGE}:v1.2.3-amd64`, 'sha256:a');
    const r = bash([SCRIPT, 'refuse', IMAGE, 'v1.2.3', 'v1.2.3-amd64', 'v1.2.3-arm64'], reg.env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `::error::refusing to publish: ${IMAGE}:v1.2.3 does not exist, but ${IMAGE}:v1.2.3-amd64 (sha256:a) do.`,
    );
    expect(r.stderr).toContain(
      'delete those package versions in GHCR (no published v1.2.3 names them) and re-run, or release a new version.',
    );
    expect(reg.calls().filter((c) => c.includes(' create '))).toEqual([]);
  });

  it('stops on a tag it cannot read rather than taking it as absent', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'refuse', IMAGE, 'v1.2.3'], {
      ...reg.env,
      STUB_UNREADABLE: `${IMAGE}:v1.2.3`,
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${IMAGE}:v1.2.3 could not be read, so the publish stops`);
    expect(r.stderr).toContain('401 Unauthorized');
  });
});

describe('publish-image.sh join and move', () => {
  it('tags each platform <version>-<arch>, then joins them under the exact tag last', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'join', IMAGE, 'v1.2.3', 'amd64=sha256:a', 'arm64=sha256:b'], reg.env);
    expect(r.status, r.stderr).toBe(0);
    expect(reg.calls().filter((c) => c.includes(' create '))).toEqual([
      `docker buildx imagetools create --prefer-index=false --tag ${IMAGE}:v1.2.3-amd64 ${IMAGE}@sha256:a`,
      `docker buildx imagetools create --prefer-index=false --tag ${IMAGE}:v1.2.3-arm64 ${IMAGE}@sha256:b`,
      `docker buildx imagetools create --tag ${IMAGE}:v1.2.3 ${IMAGE}@sha256:a ${IMAGE}@sha256:b`,
    ]);
    expect(reg.read(`${IMAGE}:v1.2.3-amd64`)).toBe('sha256:a');
    expect(reg.read(`${IMAGE}:v1.2.3-arm64`)).toBe('sha256:b');
    expect(r.stdout.trim()).toBe(reg.read(`${IMAGE}:v1.2.3`));
  });

  it('writes no exact tag when a platform tag reads back at another digest', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'join', IMAGE, 'v1.2.3', 'amd64=sha256:a'], {
      ...reg.env,
      STUB_DRIFT: '1',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      `${IMAGE}:v1.2.3-amd64 reads sha256:drifted after it was tagged, not sha256:a`,
    );
    expect(reg.read(`${IMAGE}:v1.2.3`)).toBeUndefined();
  });

  it('refuses a platform not given as <arch>=<digest>', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'join', IMAGE, 'v1.2.3', 'sha256:a'], reg.env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("join: give each platform as <arch>=<digest>, got 'sha256:a'");
    expect(reg.calls()).toEqual([]);
  });

  it('refuses a join with no platform digest', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'join', IMAGE, 'v1.2.3'], reg.env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('join: no per-platform digest given');
  });

  it('moves each moving tag onto the digest and reads it back there', () => {
    const reg = registry();
    reg.tag(`${IMAGE}:v1`, 'sha256:previous');
    const r = bash([SCRIPT, 'move', IMAGE, 'sha256:new', 'v1'], reg.env);
    expect(r.status, r.stderr).toBe(0);
    expect(reg.read(`${IMAGE}:v1`)).toBe('sha256:new');
    expect(r.stdout.trim()).toBe(`${IMAGE}:v1 -> sha256:new`);
  });

  it('is red when the moving tag reads back at another digest', () => {
    const reg = registry();
    const r = bash([SCRIPT, 'move', IMAGE, 'sha256:new', 'v1'], { ...reg.env, STUB_DRIFT: '1' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`${IMAGE}:v1 reads sha256:drifted after the move, not sha256:new`);
  });
});

describe('the publish-image composite', () => {
  const steps = compositeSteps();

  function plan(env: Record<string, string>): {
    status: number;
    stderr: string;
    outputs: string;
    calls: string[];
  } {
    const reg = registry();
    const out = path.join(reg.dir, 'output');
    writeFileSync(out, '');
    const script = path.join(reg.dir, 'plan.sh');
    writeFileSync(script, `set -eo pipefail\n${runBody(steps, 'plan', ACTION_YML)}`);
    const r = bash([script], {
      ...reg.env,
      GITHUB_ACTION_PATH: ACTION_DIR,
      GITHUB_OUTPUT: out,
      IMAGE,
      VERSION: 'v1.2.3',
      MOVING_TAGS: '',
      PUSH: 'true',
      ...env,
    });
    // A step's `::error::` goes to stdout, as the workflows' own steps write it; the script's to stderr.
    return {
      status: r.status,
      stderr: r.stdout + r.stderr,
      outputs: readFileSync(out, 'utf-8'),
      calls: reg.calls(),
    };
  }

  it('runs plan, one build per platform, join, then move, in that order', () => {
    expect(steps.map((s) => s.id ?? s.name)).toEqual([
      'plan',
      'amd64',
      'arm64',
      'join',
      'verify',
      'Move the moving tags onto ${{ inputs.version }}',
    ]);
  });

  describe('the upload runs the platform guard on each pushed image', () => {
    /** `docker manifest inspect --verbose` of an index, one entry per architecture. */
    const index = (...archs: string[]): string =>
      JSON.stringify(
        archs.map((architecture) => ({
          Ref: architecture,
          Descriptor: { platform: { architecture, os: 'linux' } },
        })),
      );

    function verify(
      platforms: string,
      manifest: string,
    ): {
      status: number;
      output: string;
      calls: string[];
    } {
      const reg = registry();
      const script = path.join(reg.dir, 'verify.sh');
      writeFileSync(script, `set -eo pipefail\n${runBody(steps, 'verify', ACTION_YML)}`);
      const r = bash([script], {
        ...reg.env,
        GITHUB_ACTION_PATH: ACTION_DIR,
        IMAGE,
        VERSION: 'v1.2.3',
        PLATFORMS: platforms,
        STUB_MANIFEST: manifest,
      });
      return { status: r.status, output: r.stdout + r.stderr, calls: reg.calls() };
    }

    it('runs after the join and only when the publish pushed', () => {
      const ids = steps.map((s) => s.id);
      expect(ids.indexOf('verify')).toBe(ids.indexOf('join') + 1);
      expect(steps.find((s) => s.id === 'verify')?.if).toBe("inputs.push == 'true'");
    });

    it('reads the pushed <image>:<version> once per platforms entry', () => {
      const r = verify('linux/amd64,linux/arm64', index('amd64', 'arm64'));
      expect(r.status, r.output).toBe(0);
      expect(r.calls).toEqual([
        `docker manifest inspect --verbose ${IMAGE}:v1.2.3`,
        `docker manifest inspect --verbose ${IMAGE}:v1.2.3`,
      ]);
      expect(r.output).toContain(`ok ${IMAGE}:v1.2.3 publishes linux/amd64`);
      expect(r.output).toContain(`ok ${IMAGE}:v1.2.3 publishes linux/arm64`);
    });

    it('fails the publish when a platforms entry is absent from the pushed image', () => {
      const r = verify('linux/amd64,linux/arm64', index('amd64'));
      expect(r.status).toBe(1);
      expect(r.output).toContain(`${IMAGE}:v1.2.3 - MISSING PLATFORM linux/arm64`);
    });
  });

  it.each(['amd64', 'arm64'])(
    'pushes linux/%s alone, by digest with no tag, with provenance and SBOM off and no cache',
    (arch) => {
      const step = steps.find((s) => s.id === arch)!;
      expect(step.uses).toBe('docker/build-push-action@v7');
      expect(step.if).toBe(`steps.plan.outputs.${arch} == 'true'`);
      expect(step.with).toEqual({
        context: '${{ inputs.context }}',
        file: '${{ inputs.file }}',
        platforms: `linux/${arch}`,
        outputs:
          "type=image,name=${{ inputs.image }},push-by-digest=true,name-canonical=true,push=${{ inputs.push == 'true' }}",
        provenance: false,
        sbom: false,
        labels: '${{ inputs.labels }}',
        'secret-files': '${{ inputs.secret-files }}',
      });
    },
  );

  it('refuses every exact tag it would write: <version> and <version>-<arch> per platform', () => {
    const both = plan({ PLATFORMS: 'linux/amd64,linux/arm64' });
    expect(both.status, both.stderr).toBe(0);
    expect(both.outputs).toBe('amd64=true\narm64=true\n');
    expect(both.calls.map((c) => c.split(' ')[4])).toEqual([
      `${IMAGE}:v1.2.3`,
      `${IMAGE}:v1.2.3-amd64`,
      `${IMAGE}:v1.2.3-arm64`,
    ]);

    const one = plan({ PLATFORMS: 'linux/arm64' });
    expect(one.outputs).toBe('amd64=false\narm64=true\n');
    expect(one.calls.map((c) => c.split(' ')[4])).toEqual([
      `${IMAGE}:v1.2.3`,
      `${IMAGE}:v1.2.3-arm64`,
    ]);
  });

  it.each([
    [
      'linux/amd64,linux/386',
      "publish-image builds linux/amd64 and linux/arm64 only, got platform 'linux/386'",
    ],
    [' ', 'publish-image needs platforms: linux/amd64, linux/arm64, or both'],
  ])('refuses platforms %j', (platforms, message) => {
    const r = plan({ PLATFORMS: platforms });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(message);
    expect(r.calls).toEqual([]);
  });

  it('with push false, reads no tag and builds each platform without pushing, joining or moving', () => {
    const r = plan({ PLATFORMS: 'linux/arm64', MOVING_TAGS: 'v1', PUSH: 'false' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.outputs).toBe('amd64=false\narm64=true\n');
    expect(r.calls).toEqual([]);
    expect(steps.find((s) => s.id === 'join')?.if).toBe("inputs.push == 'true'");
    expect(steps.find((s) => s.id === 'verify')?.if).toBe("inputs.push == 'true'");
    expect(steps.at(-1)?.if).toBe("inputs.push == 'true' && inputs.moving-tags != ''");
  });

  it("join step hands the script each built platform's digest as <arch>=<digest>", () => {
    const reg = registry();
    const out = path.join(reg.dir, 'output');
    writeFileSync(out, '');
    const script = path.join(reg.dir, 'join.sh');
    writeFileSync(script, `set -eo pipefail\n${runBody(steps, 'join', ACTION_YML)}`);
    const r = bash([script], {
      ...reg.env,
      GITHUB_ACTION_PATH: ACTION_DIR,
      GITHUB_OUTPUT: out,
      IMAGE,
      VERSION: 'v1.2.3',
      AMD64_DIGEST: '',
      ARM64_DIGEST: 'sha256:b',
    });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(reg.calls().filter((c) => c.includes(' create '))).toEqual([
      `docker buildx imagetools create --prefer-index=false --tag ${IMAGE}:v1.2.3-arm64 ${IMAGE}@sha256:b`,
      `docker buildx imagetools create --tag ${IMAGE}:v1.2.3 ${IMAGE}@sha256:b`,
    ]);
    expect(readFileSync(out, 'utf-8')).toBe(`digest=${reg.read(`${IMAGE}:v1.2.3`)}\n`);
  });

  it('refuses a push that is neither true nor false', () => {
    const r = plan({ PLATFORMS: 'linux/arm64', PUSH: 'yes' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("publish-image's push is 'true' or 'false', got 'yes'");
    expect(r.calls).toEqual([]);
  });

  it('refuses a moving tag that is also an exact tag', () => {
    const r = plan({ PLATFORMS: 'linux/amd64', MOVING_TAGS: 'v1 v1.2.3' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(
      "moving tag 'v1.2.3' is also an exact tag of this publish; an exact tag never moves",
    );
  });
});

describe('the devkit publishers push only through the composite', () => {
  it.each([
    [PUBLISH_DOCKER, 'publish'],
    [UPLOAD_ARTIFACTS, 'upload'],
  ])('%s has no build-push step of its own', (rel, jobId) => {
    const steps = jobSteps(rel, jobId);
    expect(steps.filter((s) => (s.uses ?? '').startsWith('docker/build-push-action@'))).toEqual([]);
    expect(steps.filter((s) => s.uses === COMPOSITE).length).toBeGreaterThan(0);
  });

  it('gco-publish-docker moves the major tag beside the exact one', () => {
    const step = jobSteps(PUBLISH_DOCKER, 'publish').find((s) => s.uses === COMPOSITE)!;
    expect(step.with).toMatchObject({
      image: '${{ steps.img.outputs.name }}',
      version: '${{ steps.version.outputs.tag }}',
      'moving-tags': '${{ steps.version.outputs.major }}',
      platforms: 'linux/amd64,linux/arm64',
    });
  });

  it('gco-release-upload-artifacts publishes the migration image from the root with the registry credential', () => {
    const step = jobSteps(UPLOAD_ARTIFACTS, 'upload').find(
      (s) => s.uses === COMPOSITE && s.if === "steps.type.outputs.type == 'postgres'",
    );
    expect(step?.with).toEqual({
      image: '${{ steps.meta.outputs.image }}',
      version: '${{ steps.meta.outputs.version }}',
      platforms: '${{ inputs.platforms }}',
      context: '.',
      file: '${{ inputs.service-path }}/Dockerfile',
      'secret-files': 'npmrc=${{ env.NPM_CONFIG_USERCONFIG }}',
    });
  });
});

describe('gco-release-upload-artifacts kinds', () => {
  const steps = jobSteps(UPLOAD_ARTIFACTS, 'upload');

  function runStep(
    id: string,
    tree: Record<string, string>,
    env: Record<string, string>,
  ): { status: number; stderr: string; outputs: Record<string, string> } {
    const root = makeScratch();
    for (const [file, content] of Object.entries(tree)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    const out = path.join(root, '.output');
    writeFileSync(out, '');
    const script = path.join(root, '.step.sh');
    writeFileSync(script, `set -eo pipefail\n${runBody(steps, id, UPLOAD_ARTIFACTS)}`);
    const r = bash(
      [script],
      { GITHUB_OUTPUT: out, GITHUB_REPOSITORY: 'Galanov-and-Co/example-app', ...env },
      root,
    );
    const outputs = Object.fromEntries(
      readFileSync(out, 'utf-8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
    return { status: r.status, stderr: r.stdout + r.stderr, outputs };
  }

  const DB = {
    'server/postgres/main/package.json': '{}',
    'server/postgres/main/Dockerfile': 'FROM scratch\n',
  };

  it.each([
    ['server/postgres/main', 'postgres', DB],
    ['server/api', 'go', { 'server/api/go.mod': 'module x\n' }],
    ['frontend/main', 'node', { 'frontend/main/package.json': '{}' }],
  ])('detects %s as %s', (servicePath, type, tree) => {
    const r = runStep('type', tree, { SERVICE_PATH: servicePath });
    expect(r.status, r.stderr).toBe(0);
    expect(r.outputs).toEqual({ type });
  });

  it('refuses a database package with no Dockerfile', () => {
    const r = runStep(
      'type',
      { 'server/postgres/main/package.json': '{}' },
      { SERVICE_PATH: 'server/postgres/main' },
    );
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('server/postgres/main is a database package with no Dockerfile');
  });

  it('names the migration image {repo}/postgres-<db> at the manifest version', () => {
    const tree = {
      ...DB,
      '.github/release-please-config.json': JSON.stringify({
        packages: { 'server/postgres/main': { component: 'postgres-main' } },
      }),
      '.release-please-manifest.json': JSON.stringify({ 'server/postgres/main': '1.4.0' }),
    };
    const r = runStep('meta', tree, {
      SERVICE_PATH: 'server/postgres/main',
      SERVICE_TYPE: 'postgres',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.outputs).toEqual({
      component: 'postgres-main',
      'package-name': 'postgres-main',
      version: '1.4.0',
      tag: 'postgres-main-v1.4.0',
      image: 'ghcr.io/galanov-and-co/example-app/postgres-main',
    });
  });
});
