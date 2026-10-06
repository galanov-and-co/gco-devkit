// The server build in a Node process started without the global `navigator`
// (`node --no-experimental-global-navigator`): the built entry (`pnpm build` comes first) loads, and a run folder
// writes a file under the name it was given. src/runtime-fs.ts asks the file system how the runtime reads a path
// and reads no global, so the build loads with or without one.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const DIST = path.join(import.meta.dirname, '../../dist');
const scratch = mkdtempSync(path.join(tmpdir(), 'agent-no-navigator-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

it('the server entry loads without a global navigator, and a run folder writes a file as it is named', () => {
  const script = [
    `const server = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'server.js')).href)});`,
    `const { RunFolder } = await import(${JSON.stringify(pathToFileURL(path.join(DIST, 'run-folder.js')).href)});`,
    `const file = new RunFolder(${JSON.stringify(scratch)}, 'run').write('my%20notes 100%.txt', new Uint8Array([120]));`,
    'console.log(JSON.stringify({ navigator: typeof globalThis.navigator, createAgent: typeof server.createAgent, file }));',
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    ['--no-experimental-global-navigator', '--input-type=module', '--eval', script],
    { encoding: 'utf8', timeout: 50_000 },
  );
  expect(child.status, child.stderr).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    navigator: 'undefined',
    createAgent: 'function',
    file: `${scratch}/agent/run/1-my%20notes 100%.txt`,
  });
  expect(readdirSync(`${scratch}/agent/run`)).toEqual(['1-my%20notes 100%.txt']);
}, 60_000);
