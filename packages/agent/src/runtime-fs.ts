// `node:fs` for the files that run in both builds: the one place a path becomes the runtime's. `workerd` handles
// a path as a file URL, so two spellings can name one entry there (src/runtime-names.ts). Every call here gives
// its path through `given`, and a name that comes back is read back, so a caller works in spelled names on either
// runtime and a name means one entry. On Node a path is given as it is. Calls that take an open file's descriptor
// pass through. tests/unit/runtime-fs.unit.test.ts reads this file to show that no call goes round `given`.
import * as fs from 'node:fs';

import { runtimePath, spelledName, spelledPath } from './runtime-names.js';

export type Stats = fs.Stats;
// These take an open file's descriptor and no path.
export const closeSync = fs.closeSync;
export const fstatSync = fs.fstatSync;
export const fsyncSync = fs.fsyncSync;
export const ftruncateSync = fs.ftruncateSync;
export const readSync = fs.readSync;

// `workerd` names itself so, by Cloudflare's word a reliable sign of it
// (https://developers.cloudflare.com/workers/runtime-apis/web-standards/#navigatoruseragent). A runtime with no
// `navigator` is not `workerd`: Node has the global from 21, and a host can start it without
// (`--no-experimental-global-navigator`).
const IN_WORKERD = globalThis.navigator?.userAgent === 'Cloudflare-Workers';

/** `path`, spelled, as the runtime's `node:fs` must be given it. */
const given: (path: string) => string = IN_WORKERD ? runtimePath : (path) => path;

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
  return IN_WORKERD ? names.map(spelledName) : names;
};
export function readFileSync(path: string): Uint8Array;
export function readFileSync(path: string, encoding: 'utf8'): string;
export function readFileSync(path: string, encoding?: 'utf8'): string | Uint8Array {
  return fs.readFileSync(given(path), encoding);
}
/** A link's target, as it is spelled. */
export const readlinkSync = (path: string): string => {
  const target = fs.readlinkSync(given(path));
  return IN_WORKERD ? spelledPath(target) : target;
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
