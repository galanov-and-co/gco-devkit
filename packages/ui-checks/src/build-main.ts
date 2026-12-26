import { execFileSync } from 'node:child_process';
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
 * Prepares the "before" site in `.visual/main`: builds `main` in a temporary folder with the project's own
 * `visual:build`. Does nothing if that commit is already there.
 */
export async function buildMain(project: string): Promise<string> {
  // For a pull request GitHub checks out a merge with the current `main`, its first parent. Elsewhere, `main` is where
  // this branch left it.
  const commit =
    process.env['GITHUB_EVENT_NAME'] === 'pull_request'
      ? git(project, 'rev-parse', 'HEAD^1')
      : git(project, 'merge-base', 'origin/main', 'HEAD');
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
