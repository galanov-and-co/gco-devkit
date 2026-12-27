import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BUILD_OUTPUT } from '../src/config/build-output.ts';
import {
  BUILD_RELEASE_COMMAND,
  BUILD_RELEASE_SCRIPT,
  buildRelease,
  RELEASE_WORK_DIR,
  withReleaseBuild,
  type RunBuild,
} from './build-release.ts';

describe('withReleaseBuild', () => {
  const scripts = { build: 'astro build', 'build:staging': 'astro build --mode staging' };

  it('adds build:release in SSR mode', () => {
    expect(withReleaseBuild('ssr', scripts)).toEqual({
      ...scripts,
      [BUILD_RELEASE_SCRIPT]: BUILD_RELEASE_COMMAND,
    });
  });

  it('takes it out in static mode, so static releases build with `build` as before', () => {
    expect(withReleaseBuild('static', withReleaseBuild('ssr', scripts))).toEqual(scripts);
  });

  it('is idempotent', () => {
    const once = withReleaseBuild('ssr', scripts);
    expect(withReleaseBuild('ssr', once)).toEqual(once);
  });
});

describe('buildRelease', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'build-release-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** The Build Output `astro build --mode <mode>` writes, recording `mode` and naming `worker`. */
  function writeBuildOutput(mode: string | undefined, worker: string | null = `web-${mode}`): void {
    const output = path.join(root, BUILD_OUTPUT);
    rmSync(output, { recursive: true, force: true });
    mkdirSync(path.join(output, 'workers/default/assets'), { recursive: true });
    writeFileSync(
      path.join(output, 'config.json'),
      JSON.stringify({ buildContext: mode === undefined ? {} : { isPreview: false, mode } }),
    );
    writeFileSync(
      path.join(output, 'workers/default/worker.config.json'),
      JSON.stringify(worker === null ? {} : { name: worker }),
    );
    writeFileSync(path.join(output, 'workers/default/assets/index.css'), String(mode));
    // What Astro still writes to its outDir beside the Build Output: no part of the release.
    mkdirSync(path.join(root, 'dist/server'), { recursive: true });
    writeFileSync(path.join(root, 'dist/server-pages.json'), '[]');
  }

  /** A stand-in for `pnpm run build:<env>` that builds in `built(env)`'s mode. */
  function fakeBuild(
    calls: string[],
    built: (env: string) => string | undefined = (env) => env,
  ): RunBuild {
    return (script) => {
      calls.push(script);
      writeBuildOutput(built(script.replace(/^build:/, '')));
      return 0;
    };
  }

  it("copies each environment's Build Output into dist/<env>/, and nothing else", () => {
    mkdirSync(path.join(root, 'dist/stale'), { recursive: true });
    const calls: string[] = [];
    buildRelease(root, fakeBuild(calls));
    expect(calls).toEqual(['build:staging', 'build:production']);
    expect(readdirSync(path.join(root, 'dist')).sort()).toEqual(['production', 'staging']);
    for (const env of ['staging', 'production']) {
      const config = JSON.parse(
        readFileSync(path.join(root, 'dist', env, 'config.json'), 'utf-8'),
      ) as { buildContext?: { mode?: unknown } };
      expect(config.buildContext?.mode).toBe(env);
      expect(
        readFileSync(path.join(root, 'dist', env, 'workers/default/assets/index.css'), 'utf-8'),
      ).toBe(env);
    }
    expect(existsSync(path.join(root, RELEASE_WORK_DIR))).toBe(false);
  });

  it('keeps no base directory: a website of several carries its base inside the assets', () => {
    // The Build Output's root is the same under any base; the assets sit under `assets/<name>/`.
    buildRelease(root, (script) => {
      const env = script.replace(/^build:/, '');
      writeBuildOutput(env);
      mkdirSync(path.join(root, BUILD_OUTPUT, 'workers/default/assets/main'), { recursive: true });
      writeFileSync(path.join(root, BUILD_OUTPUT, 'workers/default/assets/main/robots.txt'), env);
      return 0;
    });
    for (const env of ['staging', 'production']) {
      expect(
        readFileSync(
          path.join(root, 'dist', env, 'workers/default/assets/main/robots.txt'),
          'utf-8',
        ),
      ).toBe(env);
    }
  });

  it('refuses a build in another mode', () => {
    expect(() =>
      buildRelease(
        root,
        fakeBuild([], () => 'development'),
      ),
    ).toThrow(
      /the staging build's \.cloudflare\/output\/v1\/config\.json records mode "development"/,
    );
  });

  it('refuses a Build Output that names no Worker', () => {
    expect(() =>
      buildRelease(root, () => {
        writeBuildOutput('staging', null);
        return 0;
      }),
    ).toThrow(/names no Worker/);
  });

  it('refuses a build that wrote no Build Output: a static build', () => {
    expect(() => buildRelease(root, () => 0)).toThrow(/not an SSR build/);
  });

  it("refuses a stale Build Output: the build's own is removed before it runs", () => {
    writeBuildOutput('staging');
    expect(() => buildRelease(root, () => 0)).toThrow(/not an SSR build/);
  });

  it('stops on a failed build', () => {
    expect(() => buildRelease(root, () => 2)).toThrow('pnpm run build:staging exited 2.');
  });
});
