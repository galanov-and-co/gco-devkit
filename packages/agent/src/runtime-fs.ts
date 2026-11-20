// `node:fs` for the edge build: the one place a path becomes the runtime's. `workerd` handles a path as a file
// URL, so two spellings can name one entry there (src/runtime-names.ts). Every call here gives its path through
// `given`, and a name that comes back is read back, so a caller works in spelled names and a name means one entry.
// Where the edge build runs on Node, as in the Node tier of its tests, a path is given as it is. The server build
// does not load this module: it hands a run folder Node's own `node:fs` (src/host.server.ts). Calls that take an
// open file's descriptor pass through. tests/unit/runtime-fs.unit.test.ts reads this file to show that no call
// goes round `given`, in the forms that test names, and holds the list of this module's exports: the only paths
// not given through `given` are the three the module itself spells to ask how the runtime reads one.
import * as fs from 'node:fs';

import { runtimePath, spelledName, spelledPath } from './runtime-names.js';

export type Stats = fs.Stats;
// These take an open file's descriptor and no path.
export const closeSync = fs.closeSync;
export const fstatSync = fs.fstatSync;
export const fsyncSync = fs.fsyncSync;
export const ftruncateSync = fs.ftruncateSync;
export const readSync = fs.readSync;

/** This runtime's `node:fs` did not show how it reads a path, so no path is given to it. */
export class RuntimeUnknownError extends Error {
  override readonly name = 'RuntimeUnknownError';
}

/** Whether `look`, a look at a path, finds something there. */
function found(look: () => unknown): boolean {
  try {
    look();
    return true;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return false;
    throw error;
  }
}

// How the runtime reads a path is asked of its file system, and of nothing else: no global, user agent,
// compatibility flag or `process` field, each of which a host can change while the file system stays as it is
// (`workerd` under `no_global_navigator` has no `navigator` and reads a path as a file URL all the same;
// tests/workers/no-navigator). A reader of file URLs takes `%2e` for a dot, so to it `/%2e` and `/%2E` are the
// root directory, and the root lists no entry of that name: no such name is ever stored. A reader of plain paths
// finds `/%2e` only where the root holds an entry spelled so, and then lists it. The question only reads.
function asked(): boolean {
  let lower: boolean;
  let upper: boolean;
  let listed = false;
  try {
    lower = found(() => fs.lstatSync('/%2e'));
    upper = found(() => fs.lstatSync('/%2E'));
    if (lower || upper) listed = fs.readdirSync('/').some((name) => name.toLowerCase() === '%2e');
  } catch (cause) {
    throw new RuntimeUnknownError(
      `@galanov-and-co/agent cannot tell how this runtime's node:fs reads a path: ${String(cause)}`,
      { cause },
    );
  }
  if (listed || !(lower || upper)) return false;
  if (lower && upper) return true;
  throw new RuntimeUnknownError(
    "@galanov-and-co/agent cannot tell how this runtime's node:fs reads a path: it finds one of /%2e and /%2E, and the root directory lists neither",
  );
}

let urls: boolean | undefined;
/**
 * Whether this runtime's `node:fs` reads a path as a file URL, as `workerd`'s does. Asked at the first call that
 * needs it and kept; a runtime that gives no clear answer is refused with `RuntimeUnknownError`, at every call.
 */
export const pathsAreUrls = (): boolean => (urls ??= asked());

/** `path`, spelled, as the runtime's `node:fs` must be given it. */
const given = (path: string): string => (pathsAreUrls() ? runtimePath(path) : path);

/** Fails when `path` cannot be written to. */
export const canWriteSync = (path: string): void => fs.accessSync(given(path), fs.constants.W_OK);
export const appendFileSync = (path: string, content: string | Uint8Array): void =>
  fs.appendFileSync(given(path), content);
export const lstatSync = (path: string): fs.Stats => fs.lstatSync(given(path));
export const mkdirSync = (path: string, options?: { recursive?: boolean }): void =>
  void fs.mkdirSync(given(path), options);
export const openSync = (path: string, flags: string): number => fs.openSync(given(path), flags);
/** The names in a directory, as they are spelled. */
export const readdirSync = (path: string): string[] => {
  const names = fs.readdirSync(given(path));
  return pathsAreUrls() ? names.map(spelledName) : names;
};
export function readFileSync(path: string): Uint8Array;
export function readFileSync(path: string, encoding: 'utf8'): string;
export function readFileSync(path: string, encoding?: 'utf8'): string | Uint8Array {
  // Two calls, not one with `encoding` passed through: @types/node 26.4.0 and later have no overload that
  // takes `'utf8' | undefined`.
  return encoding === undefined
    ? fs.readFileSync(given(path))
    : fs.readFileSync(given(path), encoding);
}
/** A link's target, as it is spelled. */
export const readlinkSync = (path: string): string => {
  const target = fs.readlinkSync(given(path));
  return pathsAreUrls() ? spelledPath(target) : target;
};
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
