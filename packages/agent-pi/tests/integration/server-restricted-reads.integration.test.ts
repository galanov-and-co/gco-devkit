// The server build, with Pi from this package, on a host that restricts what a process reads: Node's permission
// model, with the repository readable and the temporary root writable, and nothing else (`pnpm build` comes first,
// here and in the core). The built entries make an agent and a run with a file part there, and the run folder holds
// the file. The server build gives `node:fs` every path as it is and asks the file system nothing first: a look at
// the root directory is denied on such a host.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const PACKAGE = path.join(import.meta.dirname, '../..');
const DIST = path.join(PACKAGE, 'dist');
const CORE_DIST = path.join(PACKAGE, '../agent/dist');
/** The workspace's root, which holds the installed packages the entry loads. */
const REPOSITORY = path.join(PACKAGE, '../..');
const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-restricted-reads-test-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const href = (dist: string, file: string): string =>
  JSON.stringify(pathToFileURL(path.join(dist, file)).href);

it('the server entry makes a run with a file part where the root directory cannot be read', () => {
  // No request leaves: `fetch` fails, and the run is stopped at the end of its first turn.
  const script = [
    'let fetches = 0;',
    "globalThis.fetch = async () => { fetches += 1; throw new Error('no request leaves this case'); };",
    `const { createAgent } = await import(${href(CORE_DIST, 'server.js')});`,
    `const { pi } = await import(${href(DIST, 'index.js')});`,
    "const agent = createAgent({ harnesses: { pi: pi({ auth: { provider: 'fal', apiKey: 'not-a-key' } }) } });",
    'const run = agent.run({',
    "  input: [{ type: 'text', text: 'hi' }, { type: 'file', name: 'notes.txt', data: new Uint8Array([120]) }],",
    "  model: { harness: 'pi', id: 'openai/gpt-5-nano', effort: 'low' },",
    "  tooling: 'none',",
    '});',
    'const events = [];',
    'for await (const event of run) {',
    '  events.push(event.type);',
    "  if (event.type === 'turn.finished') void run.kill();",
    '}',
    "let root; try { (await import('node:fs')).lstatSync('/'); root = 'readable'; } catch (error) { root = error.code; }",
    'console.log(JSON.stringify({ runId: run.runId, fetches, started: events[0], ended: events.at(-1), root }));',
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
  const said = JSON.parse(child.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
  expect(said).toEqual({
    runId: expect.any(String) as unknown,
    fetches: 1,
    started: 'run.started',
    ended: 'error',
    // The host this case is about: the process may not look at the root directory.
    root: 'ERR_ACCESS_DENIED',
  });
  expect(readdirSync(`${scratch}/agent`)).toEqual([said['runId']]);
  expect(readdirSync(`${scratch}/agent/${String(said['runId'])}`)).toEqual(['1-notes.txt']);
}, 60_000);
