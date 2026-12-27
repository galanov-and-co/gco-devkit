import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { MAIN, SETTINGS_FILE, type Checks } from './settings.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

/**
 * The commit of `main` to compare with. For a pull request GitHub checks out a merge with the current `main`, its first
 * parent. Elsewhere it is where this branch left `main`.
 */
export function mainCommit(project: string): string {
  const event = process.env['GITHUB_EVENT_NAME'];
  if (event === 'pull_request') {
    const { pull_request } = JSON.parse(
      readFileSync(process.env['GITHUB_EVENT_PATH']!, 'utf8'),
    ) as { pull_request: { head: { sha: string } } };
    // A second parent alone proves nothing: a branch that just merged `main` has one too.
    if (find(project, 'rev-parse', '--verify', 'HEAD^2') !== pull_request.head.sha)
      throw new Error(
        'This is not the merge commit of the pull request: check it out with actions/checkout, without a "ref" and with "fetch-depth: 2"',
      );
    return git(project, 'rev-parse', 'HEAD^1');
  }
  const commit = find(project, 'merge-base', 'origin/main', 'HEAD');
  if (!commit)
    throw new Error(
      'There is no commit that this branch and origin/main share: run `git fetch origin main`, with the whole history',
    );
  // On a laptop the work may not be committed yet.
  if (event && commit === git(project, 'rev-parse', 'HEAD'))
    throw new Error(`${commit} is on main itself, so there is nothing to compare`);
  return commit;
}

/** What git answers, or nothing if it doesn't find it. */
function find(project: string, ...args: string[]): string | undefined {
  const { status, stdout } = spawnSync('git', args, { cwd: project, encoding: 'utf8' });
  return status === 0 ? stdout.trim() : undefined;
}

/**
 * Prepares the "before" site in `.visual/main`: builds `main` in a temporary folder with the project's own
 * `visual:build`. Does nothing if that commit is already there.
 */
export async function buildMain(project: string): Promise<string> {
  const commit = mainCommit(project);
  const target = join(project, MAIN);
  const done = join(target, 'commit');
  if (existsSync(done) && readFileSync(done, 'utf8') === commit)
    return `${commit} is already built`;

  const root = git(project, 'rev-parse', '--show-toplevel');
  const checkout = mkdtempSync(join(tmpdir(), 'ui-checks-main-'));
  try {
    // A repository of its own, not a worktree: what an install writes into `.git`, such as hooks, stays there.
    git(checkout, 'init', '--quiet');
    git(checkout, 'fetch', '--quiet', '--depth=1', pathToFileURL(root).href, commit);
    git(checkout, 'checkout', '--quiet', 'FETCH_HEAD');

    const mainProject = join(checkout, git(project, 'rev-parse', '--show-prefix'));
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    const built = hasVisualBuild(mainProject);
    if (built) {
      const pnpm = (cwd: string, ...args: string[]) =>
        execFileSync('pnpm', args, { cwd, stdio: 'inherit' });
      pnpm(checkout, 'install', '--frozen-lockfile');
      pnpm(mainProject, 'run', 'visual:build');
      const { checks } = (await import(pathToFileURL(join(mainProject, SETTINGS_FILE)).href)) as {
        checks: Checks;
      };
      cpSync(join(mainProject, checks.build), join(target, 'build'), { recursive: true });
      cpSync(join(mainProject, 'visual'), join(target, 'visual'), { recursive: true });
      writeFileSync(join(target, 'checks.json'), JSON.stringify(checks));
    }
    // Written last: without it, an unfinished build counts as missing.
    writeFileSync(done, commit);
    return built
      ? `Built ${commit}`
      : `${commit} has no visual:build yet, so every screen counts as new`;
  } finally {
    rmSync(checkout, { recursive: true, force: true });
  }
}

function hasVisualBuild(project: string): boolean {
  const file = join(project, 'package.json');
  if (!existsSync(file)) return false;
  const { scripts } = JSON.parse(readFileSync(file, 'utf8')) as {
    scripts?: Record<string, string>;
  };
  return !!scripts?.['visual:build'];
}
