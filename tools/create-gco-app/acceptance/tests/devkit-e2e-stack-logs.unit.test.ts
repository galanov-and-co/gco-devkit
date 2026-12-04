/**
 * UNIT — `gco-e2e-ci.yml` prints the stack's container logs when the stack fails to start or to answer, before
 * "Tear down stack" removes the containers, and prints nothing extra on a healthy run.
 *
 * Two halves. The structural half reads the workflow: the step's condition, the step ids it names, its place between
 * the health wait and the teardown, and that it reads nothing that prints the environment. The executed half runs the
 * step body under the runner's `run:` shell with `docker` replaced by a stub, and shows one collapsed group per
 * service, stopped containers included.
 *
 * Not checked here: what the containers print. That is a caller's failing run of the workflow.
 */

import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { DEVKIT_ROOT } from '../harness/devkit-root.js';

const WORKFLOW = path.join(DEVKIT_ROOT, '.github/workflows/gco-e2e-ci.yml');

const PRINT_LOGS = 'Print stack logs';
const CONDITION = "failure() && (steps.stack-up.outcome == 'failure' || steps.stack-health.outcome == 'failure')";

interface Step {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
}

async function steps(job: string): Promise<Step[]> {
  const workflow = parseYaml(await readFile(WORKFLOW, 'utf-8')) as { jobs: Record<string, { steps?: Step[] }> };
  return workflow.jobs[job]?.steps ?? [];
}

function indexOf(list: Step[], name: string): number {
  const index = list.findIndex((entry) => entry.name === name);
  expect(index, `step "${name}"`).toBeGreaterThanOrEqual(0);
  return index;
}

describe('gco-e2e-ci — an unhealthy stack prints its container logs', () => {
  it('runs only when the stack start or the health wait failed, between the wait and the teardown', async () => {
    for (const job of ['e2e_tests', 'e2e_shards']) {
      const list = await steps(job);
      const print = list[indexOf(list, PRINT_LOGS)]!;

      expect(print.if, job).toBe(CONDITION);
      expect(list[indexOf(list, 'Start full stack')]!.id, job).toBe('stack-up');
      expect(list[indexOf(list, 'Wait for stack health')]!.id, job).toBe('stack-health');
      expect(indexOf(list, PRINT_LOGS), job).toBe(indexOf(list, 'Wait for stack health') + 1);
      expect(indexOf(list, PRINT_LOGS), job).toBeLessThan(indexOf(list, 'Tear down stack'));
    }
  });

  it('reads container output only, bounded, never the environment', async () => {
    const run = (await steps('e2e_tests')).find((entry) => entry.name === PRINT_LOGS)?.run ?? '';

    expect(run).toContain('--tail=300');
    expect(run).not.toMatch(/\bdocker\s+(compose\s+config|inspect)\b/);
    expect(run).not.toMatch(/\s(-f|--follow)\b/);
  });

  describe('executed', () => {
    let dir: string | undefined;
    afterEach(async () => {
      if (dir) await rm(dir, { recursive: true, force: true });
    });

    it('prints ps, then one collapsed group per service, stopped ones included', async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'e2e-stack-logs-'));
      const calls = path.join(dir, 'calls');
      // A stub that lists two services for `ps --all --services` and records every call.
      await writeFile(
        path.join(dir, 'docker'),
        [
          '#!/usr/bin/env bash',
          `echo "$*" >> '${calls}'`,
          'case "$*" in',
          '  "compose ps --all --services") printf "website\\nworker\\n" ;;',
          '  "compose ps --all") echo "NAME STATUS" ;;',
          '  compose\\ logs*) echo "log of ${!#}" ;;',
          'esac',
        ].join('\n'),
      );
      await chmod(path.join(dir, 'docker'), 0o755);
      const run = (await steps('e2e_tests')).find((entry) => entry.name === PRINT_LOGS)?.run ?? '';

      // The runner's default `run:` shell.
      const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', run], {
        encoding: 'utf-8',
        env: { ...process.env, PATH: `${dir}:${process.env['PATH'] ?? ''}` },
      });

      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout.split('\n').filter(Boolean)).toEqual([
        'NAME STATUS',
        '::group::website (last 300 lines)',
        'log of website',
        '::endgroup::',
        '::group::worker (last 300 lines)',
        'log of worker',
        '::endgroup::',
      ]);
      expect((await readFile(calls, 'utf-8')).split('\n').filter((line) => line.startsWith('compose logs'))).toEqual([
        'compose logs --no-color --timestamps --tail=300 website',
        'compose logs --no-color --timestamps --tail=300 worker',
      ]);
    });
  });
});
