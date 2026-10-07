// `node:fs` for the tests' own setup and readback, by spelled name on either runtime. In `workerd` a path is given
// as src/runtime-names.ts maps it, and a name that comes back is read back through it, so a test makes and finds
// the entry a spelled name means on Node. It is written apart from src/runtime-fs.ts, which it checks.
// It tells `workerd` by a global only `workerd` has, with or without `navigator`; src/runtime-fs.ts asks the
// file system.
import * as fs from 'node:fs';

import { runtimePath, spelledName, spelledPath } from '../../src/runtime-names.js';

export const IN_WORKERD = 'WebSocketPair' in globalThis;
const given = (path: string): string => (IN_WORKERD ? runtimePath(path) : path);

export const chmodSync = (path: string, mode: number): void => fs.chmodSync(given(path), mode);
export const lstatSync = (path: string): fs.Stats => fs.lstatSync(given(path));
export const mkdirSync = (path: string, options?: fs.MakeDirectoryOptions): void =>
  void fs.mkdirSync(given(path), options);
export const readdirSync = (path: string): string[] =>
  fs.readdirSync(given(path)).map((name) => (IN_WORKERD ? spelledName(name) : name));
export const readFileSync = (path: string): string => fs.readFileSync(given(path), 'utf8');
export const readlinkSync = (path: string): string => {
  const target = fs.readlinkSync(given(path));
  return IN_WORKERD ? spelledPath(target) : target;
};
export const rmSync = (path: string, options?: fs.RmOptions): void =>
  fs.rmSync(given(path), options);
export const symlinkSync = (target: string, path: string): void =>
  fs.symlinkSync(given(target), given(path));
export const linkSync = (existing: string, path: string): void =>
  fs.linkSync(given(existing), given(path));
export const writeFileSync = (path: string, content: string): void =>
  fs.writeFileSync(given(path), content);
