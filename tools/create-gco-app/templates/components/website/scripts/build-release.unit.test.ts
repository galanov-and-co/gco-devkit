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

  /** A stand-in for `pnpm run build:<env>`: writes the SSR layout the adapter writes, for `wrote`'s environment. */
  function fakeBuild(
    calls: string[],
    wrote: (env: string) => string | undefined = (env) => env,
  ): RunBuild {
    return (script, environment) => {
      calls.push(`${script} CLOUDFLARE_ENV=${environment}`);
      const target = wrote(environment);
      mkdirSync(path.join(root, 'dist/client'), { recursive: true });
      writeFileSync(path.join(root, 'dist/client/index.css'), environment);
      if (target !== undefined) {
        mkdirSync(path.join(root, 'dist/server'), { recursive: true });
        writeFileSync(
          path.join(root, 'dist/server/wrangler.json'),
          JSON.stringify({ targetEnvironment: target }),
        );
      }
      return 0;
    };
  }

  it('builds each environment with CLOUDFLARE_ENV into dist/<env>/', () => {
    mkdirSync(path.join(root, 'dist/stale'), { recursive: true });
    const calls: string[] = [];
    buildRelease(root, fakeBuild(calls));
    expect(calls).toEqual([
      'build:staging CLOUDFLARE_ENV=staging',
      'build:production CLOUDFLARE_ENV=production',
    ]);
    expect(readdirSync(path.join(root, 'dist')).sort()).toEqual(['production', 'staging']);
    for (const env of ['staging', 'production']) {
      const config = JSON.parse(
        readFileSync(path.join(root, 'dist', env, 'server/wrangler.json'), 'utf-8'),
      ) as { targetEnvironment?: unknown };
      expect(config.targetEnvironment).toBe(env);
      expect(readFileSync(path.join(root, 'dist', env, 'client/index.css'), 'utf-8')).toBe(env);
    }
    expect(existsSync(path.join(root, RELEASE_WORK_DIR))).toBe(false);
  });

  it('keeps a build under a base, as a website of several writes it', () => {
    buildRelease(root, (script, environment) => {
      mkdirSync(path.join(root, 'dist/main/server'), { recursive: true });
      writeFileSync(
        path.join(root, 'dist/main/server/wrangler.json'),
        JSON.stringify({ targetEnvironment: environment }),
      );
      return script === `build:${environment}` ? 0 : 1;
    });
    for (const env of ['staging', 'production']) {
      expect(existsSync(path.join(root, 'dist', env, 'main/server/wrangler.json')), env).toBe(true);
    }
  });

  it('refuses a build that wrote two Worker configs', () => {
    expect(() =>
      buildRelease(root, () => {
        for (const base of ['main', 'admin']) {
          mkdirSync(path.join(root, 'dist', base, 'server'), { recursive: true });
          writeFileSync(path.join(root, 'dist', base, 'server/wrangler.json'), '{}');
        }
        return 0;
      }),
    ).toThrow(/wrote more than one Worker config/);
  });

  it('refuses a build CLOUDFLARE_ENV did not reach', () => {
    expect(() =>
      buildRelease(
        root,
        fakeBuild([], () => 'staging'),
      ),
    ).toThrow(/production build's dist\/server\/wrangler.json is for "staging"/);
  });

  it('refuses a static build', () => {
    expect(() =>
      buildRelease(
        root,
        fakeBuild([], () => undefined),
      ),
    ).toThrow(/not an SSR build/);
  });

  it('stops on a failed build', () => {
    expect(() => buildRelease(root, () => 2)).toThrow(
      'pnpm run build:staging (CLOUDFLARE_ENV=staging) exited 2.',
    );
  });
});
