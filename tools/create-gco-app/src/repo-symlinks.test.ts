import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

// GitHub's action downloader refuses a repository that carries a dangling symlink, so one
// anywhere in the tracked tree breaks every `gco-devkit@v1` action consumer at job setup
// (gco-devkit#476). Mode 120000 is git's symlink mode.
describe('tracked symlinks', () => {
  it('all resolve inside the repository', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    const links = execFileSync('git', ['ls-files', '-s'], { cwd: repoRoot, encoding: 'utf-8' })
      .split('\n')
      .filter((line) => line.startsWith('120000 '))
      .map((line) => line.split('\t')[1] ?? '');

    // Non-empty on purpose: the repository root carries `CLAUDE.md`, so an empty list means the
    // parse broke, and the assertion below would pass on nothing.
    expect(links.length).toBeGreaterThan(0);

    const dangling = links.filter((link) => !existsSync(path.join(repoRoot, link)));
    expect(dangling).toEqual([]);
  });
});
