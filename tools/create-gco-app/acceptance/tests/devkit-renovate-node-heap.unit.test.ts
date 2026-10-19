/**
 * The shared Renovate preset caps the heap of the Node child processes Renovate runs.
 *
 * Renovate runs `pnpm install --lockfile-only` as a child process. On the GitHub-hosted
 * `ubuntu-latest` runner for a private repository (2 CPU, 8 GB) that child's default heap is
 * about 1.9 GB, and nightale's catalog-major lockfile update needs 2006 MB live. Without
 * `toolSettings.nodeMaxMemory` the update aborts out of heap and the pull request ships a
 * `pnpm-workspace.yaml` change with a stale lockfile (gco-portfolio#169).
 *
 * The floor is the measured passing cap, 3072 MB, not the 2006 MB live peak: the peak before
 * GC was 2074 MB, and a cap near the ~1.9 GB default reproduces the OOM. The ceiling, half the
 * runner, keeps the child inside the runner beside Renovate's own process.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { DEVKIT_ROOT } from '../harness/devkit-root.js';
import { asRecord } from '../harness/reusable-contract.js';

const RENOVATE_PRESET = path.join(DEVKIT_ROOT, 'configs/renovate/default.json');

/** The lowest cap measured to pass nightale's gco-doctor 4 lockfile update (1800 aborted). */
const MEASURED_PASSING_CAP_MB = 3072;

/** Half the 8 GB runner: the rest is Renovate's own process, the runner agent and the OS. */
const RUNNER_CEILING_MB = 4096;

describe('the shared Renovate preset heap cap for Node child processes', () => {
  it('sets `toolSettings.nodeMaxMemory` at or above the measured passing cap and within the runner', async () => {
    const preset = asRecord(JSON.parse(await readFile(RENOVATE_PRESET, 'utf8')) as unknown);
    const toolSettings = asRecord(preset?.['toolSettings']);
    const nodeMaxMemory = toolSettings?.['nodeMaxMemory'];

    expect(
      Number.isInteger(nodeMaxMemory),
      `${RENOVATE_PRESET}: toolSettings.nodeMaxMemory must be an integer (MiB), got ${String(nodeMaxMemory)}`,
    ).toBe(true);
    expect(nodeMaxMemory as number).toBeGreaterThanOrEqual(MEASURED_PASSING_CAP_MB);
    expect(nodeMaxMemory as number).toBeLessThanOrEqual(RUNNER_CEILING_MB);
  });
});
