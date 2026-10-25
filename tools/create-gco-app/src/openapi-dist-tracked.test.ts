/**
 * The scaffold's root `.gitignore` keeps the bundled OpenAPI specs in git and every other `dist/` out of it
 * (gco-devkit#289).
 *
 * `portfolio/rules/packages/openapi.md` §3 requires `packages/openapi/dist/*.yaml` committed, and a component's
 * `openapi:codegen:check` reads `dist/edge.yaml` without building the package first. A bare `dist/` swallowed them,
 * so the initial scaffold commit carried no specs and the component gate failed on a fresh clone. `git check-ignore`
 * judges each path against the template file as the scaffold writes it, in a repository that reads no other
 * excludes.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT_GITIGNORE = path.join(import.meta.dirname, '..', 'templates', 'root', 'gitignore');

let repo = '';
let globalConfig = '';

/**
 * The environment git runs under: no global excludes, and none of the variables a hook or a parent git process
 * sets that would point it at another repository or config.
 */
function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: globalConfig };
  for (const name of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_COUNT',
  ]) {
    delete env[name];
  }
  return env;
}

beforeAll(() => {
  repo = mkdtempSync(path.join(tmpdir(), 'cga-openapi-dist-'));
  // A global config or the default `~/.config/git/ignore` could decide a path before the scaffold's own file does.
  globalConfig = path.join(repo, '..', `${path.basename(repo)}.gitconfig`);
  writeFileSync(globalConfig, '[core]\n\texcludesFile = /dev/null\n', 'utf-8');
  execFileSync('git', ['init', '-q'], { cwd: repo, env: gitEnv() });
  copyFileSync(ROOT_GITIGNORE, path.join(repo, '.gitignore'));
});

afterAll(() => {
  if (repo) rmSync(repo, { recursive: true, force: true });
  if (globalConfig) rmSync(globalConfig, { force: true });
});

/** True when the scaffold's `.gitignore` ignores `relative`; `git check-ignore` exits 0 ignored, 1 not. */
function ignored(relative: string): boolean {
  const result = spawnSync('git', ['check-ignore', '-q', '--no-index', relative], {
    cwd: repo,
    env: gitEnv(),
  });
  if (result.status !== 0 && result.status !== 1) {
    throw new Error(
      `git check-ignore ${relative} exited ${String(result.status)}: ${String(result.stderr)}`,
    );
  }
  return result.status === 0;
}

describe('root gitignore: packages/openapi/dist', () => {
  it.each([
    'packages/openapi/dist/edge.yaml',
    'packages/openapi/dist/server.yaml',
    'packages/openapi/dist/api.yaml',
  ])('keeps the bundled spec %s in git', (relative) => {
    expect(ignored(relative)).toBe(false);
  });

  it.each([
    'dist/index.js',
    'edge/workers/api/dist/index.js',
    'frontend/web/dist/index.html',
    'packages/other/dist/index.js',
    'packages/openapi/node_modules/x/dist/index.js',
  ])('still ignores the build output %s', (relative) => {
    expect(ignored(relative)).toBe(true);
  });
});
