// `node:fs` for the edge build: the one place a path becomes the runtime's. Cloudflare documents that `workerd`
// handles a path as a file URL internally (https://developers.cloudflare.com/workers/runtime-apis/nodejs/fs/), so a
// name holding a percent sign or a backslash may name another entry there than on Node (`my%20notes.txt` and
// `my notes.txt`; `a\b` and `a/b`). Every call here refuses such a path with `AmbiguousPathError` before the
// runtime sees it, and gives any other path as it is. The server build does not load this module: it hands a run
// folder Node's own `node:fs` (src/host.server.ts). Calls that take an open file's descriptor pass through.
import * as fs from 'node:fs';

export type Stats = fs.Stats;
// These take an open file's descriptor and no path.
export const closeSync = fs.closeSync;
export const fstatSync = fs.fstatSync;
export const fsyncSync = fs.fsyncSync;
export const ftruncateSync = fs.ftruncateSync;
export const readSync = fs.readSync;

/** A path holding `%` or `\`, which the edge build does not give the runtime. Its `code` is `EINVAL`. */
export class AmbiguousPathError extends Error {
  override readonly name = 'AmbiguousPathError';
  readonly code = 'EINVAL';

  constructor(readonly path: string) {
    super(
      `EINVAL: the edge build refuses the path '${path}': workerd reads a path as a file URL, so a name holding '%' or '\\' may name another file there`,
    );
  }
}

/** `path`, when the runtime reads it as Node does. */
function given(path: string): string {
  if (path.includes('%') || path.includes('\\')) throw new AmbiguousPathError(path);
  return path;
}

/** Fails when `path` cannot be written to. */
export const canWriteSync = (path: string): void => fs.accessSync(given(path), fs.constants.W_OK);
export const appendFileSync = (path: string, content: string | Uint8Array): void =>
  fs.appendFileSync(given(path), content);
export const lstatSync = (path: string): fs.Stats => fs.lstatSync(given(path));
export const mkdirSync = (path: string, options?: { recursive?: boolean }): void =>
  void fs.mkdirSync(given(path), options);
export const openSync = (path: string, flags: string): number => fs.openSync(given(path), flags);
export const readdirSync = (path: string): string[] => fs.readdirSync(given(path));
export function readFileSync(path: string): Uint8Array;
export function readFileSync(path: string, encoding: 'utf8'): string;
export function readFileSync(path: string, encoding?: 'utf8'): string | Uint8Array {
  // Two calls, not one with `encoding` passed through: @types/node 26.4.0 and later have no overload that
  // takes `'utf8' | undefined`.
  return encoding === undefined
    ? fs.readFileSync(given(path))
    : fs.readFileSync(given(path), encoding);
}
export const readlinkSync = (path: string): string => fs.readlinkSync(given(path));
export const renameSync = (from: string, to: string): void => fs.renameSync(given(from), given(to));
export const rmdirSync = (path: string): void => fs.rmdirSync(given(path));
export const rmSync = (path: string, options?: { recursive?: boolean; force?: boolean }): void =>
  fs.rmSync(given(path), options);
export const symlinkSync = (target: string, path: string): void =>
  fs.symlinkSync(given(target), given(path));
export const utimesSync = (path: string, accessed: Date, modified: Date): void =>
  fs.utimesSync(given(path), accessed, modified);
export const writeFileSync = (path: string, content: string | Uint8Array): void =>
  fs.writeFileSync(given(path), content);
