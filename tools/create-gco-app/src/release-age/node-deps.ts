/**
 * The real {@link ReleaseAgeDeps}: pnpm itself reads the gate and the publish time, so both come from the config
 * and the registry the failed install used, scoped registries and `pnpm-workspace.yaml` included.
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { ReleaseAgeDeps } from './retry.js';

/** `pnpm config get minimumReleaseAge` prints the minutes; anything else is not a gate this can time. */
export function parseGateMinutes(stdout: string): number {
  const text = stdout.trim();
  if (!/^\d+$/.test(text)) throw new Error(`minimumReleaseAge is not a number of minutes: ${JSON.stringify(text)}`);
  return Number(text);
}

/** `pnpm view <name>@<version> time --json` prints the package's whole time map, keyed by version. */
export function parsePublishTime(stdout: string, version: string): Date {
  const parsed: unknown = JSON.parse(stdout);
  const at = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>)[version] : undefined;
  const date = typeof at === 'string' ? new Date(at) : undefined;
  if (date === undefined || Number.isNaN(date.getTime())) throw new Error(`no publish time for version ${version}`);
  return date;
}

export function nodeReleaseAgeDeps(options: {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  log: (line: string) => void;
}): ReleaseAgeDeps {
  const pnpm = async (args: string[]): Promise<string> => {
    const { stdout } = await promisify(execFile)('pnpm', args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      encoding: 'utf-8',
      timeout: 60_000,
    });
    return stdout;
  };
  return {
    gateMinutes: async () => parseGateMinutes(await pnpm(['config', 'get', 'minimumReleaseAge'])),
    publishedAt: async (name, version) =>
      parsePublishTime(await pnpm(['view', `${name}@${version}`, 'time', '--json']), version),
    now: () => new Date(),
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    log: options.log,
  };
}
