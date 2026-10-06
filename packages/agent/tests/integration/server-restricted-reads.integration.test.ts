// The server build on a host that restricts what a process reads: Node's permission model, with the repository
// readable and the temporary root writable, and nothing else (`pnpm build` comes first). The built entry loads and
// a run folder writes a file part there. The server build gives `node:fs` every path as it is and asks the file
// system nothing first: a look at the root directory is denied on such a host.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
const DIST = path.join(PACKAGE, 'dist');
/** The workspace's root, which holds the installed packages the entry loads. */
const REPOSITORY = path.join(PACKAGE, '../..');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-restricted-reads-test-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const href = (file: string): string => JSON.stringify(pathToFileURL(path.join(DIST, file)).href);

it('the server entry loads where the root directory cannot be read, and a run folder writes a file part', () => {
  const script = [
    `const server = await import(${href('server.js')});`,
    `const { serverInternals } = await import(${href('host.server.js')});`,
    `const { RunFolder } = await import(${href('run-folder.js')});`,
    'const { tmpRoot, files } = serverInternals();',
    "const file = new RunFolder(tmpRoot, 'run', files).write('notes.txt', new Uint8Array([120]));",
    "let root; try { (await import('node:fs')).lstatSync('/'); root = 'readable'; } catch (error) { root = error.code; }",
    'console.log(JSON.stringify({ createAgent: typeof server.createAgent, file, root }));',
  ].join('\n');
  const child = spawnSync(
    process.execPath,
    [
      '--permission',
      `--allow-fs-read=${REPOSITORY}`,
      `--allow-fs-write=${scratch}`,
      '--input-type=module',
      '--eval',
      script,
    ],
    { encoding: 'utf8', timeout: 50_000, env: { ...process.env, TMPDIR: scratch } },
  );
  expect(child.status, child.stderr).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({
    createAgent: 'function',
    file: `${scratch}/agent/run/1-notes.txt`,
    // The host this case is about: the process may not look at the root directory.
    root: 'ERR_ACCESS_DENIED',
  });
  expect(readdirSync(`${scratch}/agent/run`)).toEqual(['1-notes.txt']);
}, 60_000);
