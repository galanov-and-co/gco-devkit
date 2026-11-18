/**
 * The acceptance config's reporters, built from the environment so a unit test can read what a run gets.
 *
 * `GCO_ACCEPTANCE_JSON_REPORT=<path>` appends {@link FileTimesReporter}, which writes each file's seconds to that
 * path as JSON: the per-file times CI's `acceptance` job uploads and `acceptance/durations.json` is made from. It is
 * appended in the config, never passed as a CLI `--reporter`, because a CLI reporter replaces the config's list and
 * drops `NoUnexpectedSkips` with it.
 *
 * Not Vitest's built-in `json` reporter: its per-file `endTime - startTime` adds up the tests' own durations only, so
 * a file whose `beforeAll` builds a scaffold reads as milliseconds. The packer needs what the file costs a shard.
 *
 * Imports nothing from vitest at runtime: the config passes the skip reporter in.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Reporter, TestModule, Vitest } from 'vitest/node';

/** Names the file the per-file times are written to; unset or empty, no times are written. */
export const JSON_REPORT_ENV = 'GCO_ACCEPTANCE_JSON_REPORT';

/** One file's cost, as {@link FileTimesReporter} writes it. */
export interface FileTime {
  /** Relative to the config root, `/`-separated. */
  readonly file: string;
  /** The module's state when the run ended: `passed`, `failed`, `skipped`, … */
  readonly state: string;
  /** Environment setup, harness prepare, setup files, collection, then every test and hook, in seconds. */
  readonly seconds: number;
}

/** The parts of Vitest's module diagnostic {@link fileSeconds} adds. */
export interface FileDiagnostic {
  readonly environmentSetupDuration: number;
  readonly prepareDuration: number;
  readonly setupDuration: number;
  readonly collectDuration: number;
  readonly duration: number;
}

/** What a file cost its shard, in seconds, from its diagnostic's milliseconds. */
export function fileSeconds(d: FileDiagnostic): number {
  const ms =
    d.environmentSetupDuration +
    d.prepareDuration +
    d.setupDuration +
    d.collectDuration +
    d.duration;
  return Math.round(ms) / 1000;
}

/** Writes `{ files: FileTime[] }` to `outputFile` when the run ends. */
export class FileTimesReporter implements Reporter {
  private root = process.cwd();

  constructor(private readonly outputFile: string) {}

  onInit(vitest: Vitest): void {
    this.root = vitest.config.root;
  }

  onTestRunEnd(testModules: readonly TestModule[]): void {
    const files: FileTime[] = testModules
      .map((m) => ({
        file: path.relative(this.root, m.moduleId).split(path.sep).join('/'),
        state: m.state(),
        seconds: fileSeconds(m.diagnostic()),
      }))
      .sort((a, b) => a.file.localeCompare(b.file));
    mkdirSync(path.dirname(this.outputFile), { recursive: true });
    writeFileSync(this.outputFile, `${JSON.stringify({ files }, null, 2)}\n`);
  }
}

export interface ReporterInputs<R> {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The `GCO_ACCEPTANCE_ALLOW_SKIPS` name, passed in so this module needs no probe. */
  readonly allowSkipsEnv: string;
  /** Builds the skip reporter; called only when skips are not allowed. */
  readonly noUnexpectedSkips: () => R;
}

/**
 * `default`, then the skip reporter unless `allowSkipsEnv` is `1`, then {@link FileTimesReporter} when
 * `JSON_REPORT_ENV` names a file.
 */
export function acceptanceReporters<R>(
  inputs: ReporterInputs<R>,
): ('default' | R | FileTimesReporter)[] {
  const jsonReport = inputs.env[JSON_REPORT_ENV];
  return [
    'default',
    ...(inputs.env[inputs.allowSkipsEnv] === '1' ? [] : [inputs.noUnexpectedSkips()]),
    ...(jsonReport ? [new FileTimesReporter(jsonReport)] : []),
  ];
}
