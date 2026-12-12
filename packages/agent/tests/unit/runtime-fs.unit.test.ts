// The edge build's `node:fs` (src/runtime-fs.ts): every call that takes a path refuses one holding `%` or `\`, as a
// typed `EINVAL` error and before the file system is touched, and gives every other path as it is.
// tests/workers/env-edge.cases.ts in packages/agent-pi shows, in `workerd`, that the names it gives round-trip.
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import * as runtimeFs from '../../src/runtime-fs.js';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'agent-runtime-fs-test-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const plain = join(scratch, 'plain.txt');
runtimeFs.writeFileSync(plain, 'x');

/** Every export that takes a path, called with `path` in each place a path goes. */
const calls: Readonly<Record<string, (path: string) => unknown>> = {
  appendFileSync: (path) => runtimeFs.appendFileSync(path, 'x'),
  canWriteSync: (path) => runtimeFs.canWriteSync(path),
  lstatSync: (path) => runtimeFs.lstatSync(path),
  mkdirSync: (path) => runtimeFs.mkdirSync(path, { recursive: true }),
  openSync: (path) => runtimeFs.openSync(path, 'w'),
  readdirSync: (path) => runtimeFs.readdirSync(path),
  readFileSync: (path) => runtimeFs.readFileSync(path, 'utf8'),
  readlinkSync: (path) => runtimeFs.readlinkSync(path),
  'renameSync from': (path) => runtimeFs.renameSync(path, join(scratch, 'to')),
  'renameSync to': (path) => runtimeFs.renameSync(plain, path),
  rmdirSync: (path) => runtimeFs.rmdirSync(path),
  rmSync: (path) => runtimeFs.rmSync(path, { force: true }),
  'symlinkSync target': (path) => runtimeFs.symlinkSync(path, join(scratch, 'link')),
  'symlinkSync path': (path) => runtimeFs.symlinkSync(plain, path),
  utimesSync: (path) => runtimeFs.utimesSync(path, new Date(0), new Date(0)),
  writeFileSync: (path) => runtimeFs.writeFileSync(path, 'x'),
};

describe('src/runtime-fs.ts', () => {
  const refused = Object.keys(calls).flatMap((call) =>
    ['my%20notes.txt', '100%', 'a\\b', 'dir%2F/inner'].map((name) => [call, name] as const),
  );

  it.each(refused)('%s refuses %j as EINVAL and touches nothing', (call, name) => {
    const path = join(scratch, name);
    let thrown: unknown;
    try {
      calls[call]!(path);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(runtimeFs.AmbiguousPathError);
    expect(thrown).toMatchObject({ code: 'EINVAL', path, name: 'AmbiguousPathError' });
    expect((thrown as Error).message).toContain(`'${path}'`);
    expect(readdirSync(scratch).sort()).toEqual(['plain.txt']);
    expect(existsSync(plain)).toBe(true);
  });

  it('gives a name with a space, a character outside ASCII, `#` or `?` as it is', () => {
    const dir = join(scratch, 'my dir', 'über #1?');
    runtimeFs.mkdirSync(dir, { recursive: true });
    runtimeFs.writeFileSync(join(dir, 'naïve file.txt'), 'y');
    expect(runtimeFs.readdirSync(dir)).toEqual(['naïve file.txt']);
    expect(runtimeFs.readFileSync(join(dir, 'naïve file.txt'), 'utf8')).toBe('y');
    runtimeFs.rmSync(join(scratch, 'my dir'), { recursive: true });
  });
});
