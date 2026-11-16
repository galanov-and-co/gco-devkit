/**
 * Unit coverage for `bootWorker`'s child: it gets no stdin (gco-devkit#1272).
 *
 * `bootWorker` runs `pnpm exec wrangler dev`, so the row puts a `wrangler`
 * that prompts in a throwaway project's `node_modules/.bin`. With stdin an
 * open pipe that prompt waits out the ready timeout; with none it exits at
 * once and the probe settles on `'close'` with the prompt's own message.
 */

import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bootWorker } from './worker-boot.js';

const PROMPTING_WRANGLER = `#!/bin/sh
printf "Continue? "
read -r answer || { echo "wrangler prompt got no input" >&2; exit 3; }
echo "answered $answer"
`;

describe('bootWorker gives wrangler no stdin', () => {
  it('a wrangler that prompts exits at once with its own message', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'gco-boot-stdin-'));
    try {
      const bin = path.join(dir, 'node_modules', '.bin');
      await mkdir(bin, { recursive: true });
      await writeFile(path.join(dir, 'package.json'), '{"name":"boot-stdin","private":true}\n');
      await writeFile(path.join(bin, 'wrangler'), PROMPTING_WRANGLER);
      await chmod(path.join(bin, 'wrangler'), 0o755);

      const started = Date.now();
      const result = await bootWorker({ cwd: dir, readyTimeoutMs: 15_000 });
      const elapsed = Date.now() - started;

      expect(result.started).toBe(false);
      expect(result.output).toContain('wrangler prompt got no input');
      expect(elapsed, `waited ${elapsed} ms at the prompt`).toBeLessThan(5_000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
