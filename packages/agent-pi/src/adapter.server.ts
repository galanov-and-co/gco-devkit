// The Pi adapter on Node: `pi-durable`'s own Node environment, with its shell, in the process's working directory,
// and a run's transcripts as JSONL files under the agent's log directory (D16).
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeJsonlStorage } from '@earendil-works/pi-durable/storage/jsonl/node';
import type { HarnessFactory } from '@galanov-and-co/agent/harness';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { createPiHarnessOn, type PiDeps, type PiHost } from './adapter.js';

export const serverHost: PiHost = {
  build: 'server',
  cwd: () => process.cwd(),
  env: (cwd) => new NodeExecutionEnv({ cwd }),
  stored: (logDir, runId) => {
    const dir = join(logDir, runId, 'pi');
    mkdirSync(dir, { recursive: true });
    return openNodeJsonlStorage(dir, BACKGROUND_CONTEXT);
  },
};

export const createPiHarness = (deps: PiDeps): HarnessFactory =>
  createPiHarnessOn(serverHost, deps);

export type { OpenHarness, PiDeps } from './adapter.js';
