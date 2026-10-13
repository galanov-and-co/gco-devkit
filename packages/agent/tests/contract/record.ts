// Record mode's plumbing (D3): a vendor call's frames and how it ended, written through the scrubber only when no
// residue and no live key string survive. `AGENT_RECORD=1` on a live contract file writes
// `tests/contract/recordings/<adapter>/<case>.json`; any live run saves a docs-frame error's real frame to
// `tests/contract/captured/<adapter>/<case>.json` (gitignored).
import type { ChildProcess } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

import {
  findCaptureResidue,
  machineWordRefusal,
  scrubCapture,
  type MachineNames,
} from './scrub.js';

// A harness package's tests read and write their own recordings through this module: its Vitest configs name its
// `tests/contract/recordings` in `AGENT_RECORDINGS_DIR`. Unset, the directory is the core's.
export const RECORDINGS_DIR =
  process.env['AGENT_RECORDINGS_DIR'] ?? join(import.meta.dirname, 'recordings');
/** Beside the recordings, so a harness package's captures are its own too. */
export const CAPTURED_DIR = join(RECORDINGS_DIR, '..', 'captured');

/** How a vendor call ended, when it ended by a throw or a process exit, written after its last frame. */
export type RecordingEnd =
  | { readonly end: 'throw'; readonly message: string; readonly code?: string }
  | { readonly end: 'exit'; readonly signal: string | null };

export interface Recorded {
  readonly frames: readonly unknown[];
  readonly end?: RecordingEnd;
}

export interface Recording extends Recorded {
  readonly vendor: string;
  readonly version: string;
  readonly recordedAt: string;
  readonly source: 'live';
  readonly case: string;
}

const codeOf = (value: unknown): string | undefined => {
  if (typeof value !== 'object' || value === null) return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
};

/** `{ end: 'throw' }` for a thrown value; `code` is `error.code ?? error.cause?.code` (a refused `fetch`). */
export function thrownEnd(error: unknown): RecordingEnd {
  const message = error instanceof Error ? error.message : String(error);
  const code = codeOf(error) ?? (error instanceof Error ? codeOf(error.cause) : undefined);
  return code === undefined ? { end: 'throw', message } : { end: 'throw', message, code };
}

/** Drains a vendor call, keeping every frame and, when it throws, the throw after them. */
export async function recordCall(call: () => AsyncIterable<unknown>): Promise<Recorded> {
  const frames: unknown[] = [];
  try {
    for await (const frame of call()) frames.push(frame);
  } catch (error) {
    return { frames, end: thrownEnd(error) };
  }
  return { frames };
}

/** One vendor process of a case: its frames, and how it ended unless it was still running when the case ended. */
export interface ProcessSection {
  readonly frames: readonly unknown[];
  readonly end?: RecordingEnd;
}

/**
 * A case that spawns one vendor process per attempt (Codex, D20, D29 S5): one section per process, numbered in
 * spawn order, each with its own frames and ending, so replay hands each spawn its own process.
 */
export function processSections(spawns: readonly ProcessSection[]): Recorded {
  return {
    frames: spawns.map((spawn, process) => ({
      process,
      frames: [...spawn.frames],
      ...(spawn.end ? { end: spawn.end } : {}),
    })),
  };
}

/** Reads a vendor process's stdout as JSON lines, then records its exit. A line that is not JSON is kept as text. */
export async function recordProcess(child: ChildProcess): Promise<Recorded> {
  const exited = new Promise<string | null>((resolve) =>
    child.once('exit', (_code, signal) => resolve(signal)),
  );
  const frames: unknown[] = [];
  if (child.stdout) {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (line === '') continue;
      try {
        frames.push(JSON.parse(line) as unknown);
      } catch {
        frames.push(line);
      }
    }
  }
  return { frames, end: { end: 'exit', signal: await exited } };
}

export type WriteResult = { written: true; file: string } | { written: false; reason: string };

/**
 * Scrubs `value` and writes it to `file`, unless it holds this machine's host or user as a word, or residue or a live
 * key string survives. The one place a machine's names are applied: a replay and the committed-file check hold none
 * (D3).
 */
function writeSafe(
  file: string,
  value: unknown,
  guard: {
    readonly liveKeys: readonly string[];
    readonly scrubber?: ((value: unknown) => unknown) | undefined;
    readonly machine?: MachineNames | undefined;
  },
): WriteResult {
  const { liveKeys, machine } = guard;
  const scrubbed = (guard.scrubber ?? ((v: unknown) => scrubCapture(v, machine)))(value);
  const refusal = machineWordRefusal(scrubbed, machine);
  if (refusal !== undefined) return { written: false, reason: refusal };
  const residue = findCaptureResidue(scrubbed, machine);
  if (residue.length > 0) {
    return {
      written: false,
      reason: `residue: ${residue.map((r) => `${r.class} at ${r.path}`).join(', ')}`,
    };
  }
  const text = `${JSON.stringify(scrubbed, null, 2)}\n`;
  if (liveKeys.some((key) => key !== '' && text.includes(key))) {
    return { written: false, reason: 'the live key string is in the recording' };
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return { written: true, file };
}

export interface WriteRecordingOptions {
  readonly adapter: string;
  readonly caseName: string;
  readonly vendor: string;
  readonly version: string;
  readonly recorded: Recorded;
  /** The key strings the live run used; a recording holding one is not written. */
  readonly liveKeys: readonly string[];
  readonly dir?: string;
  readonly now?: () => Date;
  /** Test seam: the scrubber. */
  readonly scrubber?: (value: unknown) => unknown;
  /** Test seam: the recording machine's names; this machine's by default. */
  readonly machine?: MachineNames;
}

/**
 * Writes `<dir>/<adapter>/<case>.json`, scrubbed, or nothing when it holds this machine's host or user as a word, or
 * residue or a live key survives.
 */
export function writeRecording(options: WriteRecordingOptions): WriteResult {
  const recording: Recording = {
    vendor: options.vendor,
    version: options.version,
    recordedAt: (options.now ?? (() => new Date()))().toISOString(),
    source: 'live',
    case: options.caseName,
    frames: options.recorded.frames,
    ...(options.recorded.end ? { end: options.recorded.end } : {}),
  };
  const file = join(options.dir ?? RECORDINGS_DIR, options.adapter, `${options.caseName}.json`);
  return writeSafe(file, recording, {
    liveKeys: options.liveKeys,
    scrubber: options.scrubber,
    machine: options.machine,
  });
}

export interface WriteProbeOptions {
  readonly adapter: string;
  /** The file's name under `<dir>/<adapter>/`, without `.json`. */
  readonly name: string;
  /** The probe's reading, its header included (`source: 'probe'`), written as given once scrubbed. */
  readonly probe: object;
  readonly liveKeys?: readonly string[];
  readonly dir?: string;
  /** Test seam: the scrubber. */
  readonly scrubber?: (value: unknown) => unknown;
  /** Test seam: the recording machine's names; this machine's by default. */
  readonly machine?: MachineNames;
}

/** Writes a hand-run probe's reading to `<dir>/<adapter>/<name>.json` through the same checks as a recording. */
export function writeProbe(options: WriteProbeOptions): WriteResult {
  const file = join(options.dir ?? RECORDINGS_DIR, options.adapter, `${options.name}.json`);
  return writeSafe(file, options.probe, {
    liveKeys: options.liveKeys ?? [],
    scrubber: options.scrubber,
    machine: options.machine,
  });
}

export interface SaveCaptureOptions {
  readonly adapter: string;
  readonly caseName: string;
  /** The vendor's own frame for an error whose case replays from a docs frame. */
  readonly frame: unknown;
  readonly liveKeys?: readonly string[];
  readonly dir?: string;
  /** Test seam: the recording machine's names; this machine's by default. */
  readonly machine?: MachineNames;
}

/** Saves a captured vendor frame, scrubbed, for the adapter's record step to move over its docs frame. */
export function saveCapture(options: SaveCaptureOptions): WriteResult {
  const file = join(options.dir ?? CAPTURED_DIR, options.adapter, `${options.caseName}.json`);
  return writeSafe(file, options.frame, {
    liveKeys: options.liveKeys ?? [],
    machine: options.machine,
  });
}
