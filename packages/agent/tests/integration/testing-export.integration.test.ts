// G2: `@galanov-and-co/agent/testing` as a host installs it. `pnpm pack` makes the tarball the registry would serve, a
// throwaway host installs it, and a script there drives a job and a run through the export on scripted answers: the
// real job core and run loop over the fake harness and the fake media provider. Unit tests import `src/` and cannot
// see a broken `exports` map or a file missing from `files`; this can.
//
// `pnpm pack` runs with scripts off, so it packs the `dist/` a build left (`pnpm build` comes first, as for
// tests/integration/source-maps.integration.test.ts); the first case proves that `dist/` is what the current sources
// compile to, so a stale build fails here instead of being tested.
//
// The host installs offline: the tarball is a `file:` dependency, and each of the package's dependencies is linked
// to this package's own installed copy by an override in the host's own `pnpm-workspace.yaml`, so nothing is read
// from a store or the network.
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const require = createRequire(import.meta.url);

const PACKAGE = path.join(import.meta.dirname, '../..');
const TSC = require.resolve('typescript/lib/tsc.js');
const SLOW = 180_000;

const manifest = JSON.parse(await readFile(path.join(PACKAGE, 'package.json'), 'utf8')) as {
  name: string;
  exports: Record<string, { types?: string; default?: string }>;
  dependencies: Record<string, string>;
};

async function sh(command: string, args: readonly string[], cwd: string): Promise<string> {
  try {
    const { stdout } = await run(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message: string };
    throw new Error(
      `${command} ${args.join(' ')} failed in ${cwd}: ${failed.message}\n${failed.stdout ?? ''}\n${failed.stderr ?? ''}`,
    );
  }
}

/** The relative paths of the `.js` and `.d.ts` files under `dir`. */
async function compiled(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:js|d\.ts)$/.test(entry.name))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/** The host's script: one image job and one text run, each on scripted answers, and what came of them. */
const DRIVE = `
import {
  AgentError,
  createTestAgent,
  finished,
  inProgress,
  oneShot,
} from '${manifest.name}/testing';

const { agent, media, harness } = createTestAgent({
  media: {
    poll: [inProgress(), finished('https://files.example/fox.png', 0.04)],
    fetchFile: [new Uint8Array([7, 7, 7])],
    cancel: [new AgentError('transient', 'scripted cancel failure')],
  },
  attempts: [oneShot('a fox, drawn')],
});

const job = await agent.image({ model: 'image-high', input: { prompt: 'Draw a fox.' } });
const state = await job.wait({ timeoutMs: 30_000 });
const file = state.status === 'finished' ? state.files[0] : undefined;
const bytes = file === undefined ? [] : Array.from(await file.bytes());
const again = await agent.image.get(job.id).status();
const cancel = await job.cancel().then(
  () => 'resolved',
  (error) => error.kind,
);

let text;
for await (const event of agent.run({ input: 'Describe the fox.', model: 'review' }))
  if (event.type === 'done') text = event.text;

console.log(
  JSON.stringify({
    resolved: import.meta.resolve('${manifest.name}/testing'),
    id: job.id,
    meta: job.meta,
    state: { status: state.status, cost: state.cost, url: file?.url },
    bytes,
    again: again.status,
    cancel,
    calls: media.calls.map((call) => call.method),
    prompt: media.of('submit')[0].request.input.prompt,
    text,
    sessions: harness.callsOf('start').length,
  }),
);
`;

/** The host's types: what a test written in TypeScript names from the export. */
const TYPES = `
import { createTestAgent, type FakeAttempt, type FakeMediaScript, type TestAgent } from '${manifest.name}/testing';

const media: FakeMediaScript = { poll: [] };
const attempts: FakeAttempt[] = [];
const made: TestAgent = createTestAgent({ media, attempts });
export const id: Promise<string> = made.agent
  .image({ model: 'image-high', input: { prompt: 'p' } })
  .then((job) => job.id);
`;

let work: string;
let host: string;
let packed: { filename: string; files: { path: string }[] };

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), 'agent-testing-export-'));
  packed = JSON.parse(
    await sh(
      'pnpm',
      ['pack', '--config.ignore-scripts=true', '--pack-destination', work, '--json'],
      PACKAGE,
    ),
  ) as typeof packed;
  await sh(
    process.execPath,
    [TSC, '--project', 'tsconfig.json', '--outDir', path.join(work, 'fresh')],
    PACKAGE,
  );

  host = path.join(work, 'host');
  await mkdir(host);
  const overrides = await Promise.all(
    Object.keys(manifest.dependencies).map(
      async (name) =>
        `  ${JSON.stringify(name)}: ${JSON.stringify(`link:${await realpath(path.join(PACKAGE, 'node_modules', name))}`)}`,
    ),
  );
  await writeFile(
    path.join(host, 'package.json'),
    `${JSON.stringify(
      {
        name: 'agent-testing-host',
        private: true,
        type: 'module',
        dependencies: { [manifest.name]: `file:${packed.filename}` },
      },
      null,
      2,
    )}\n`,
  );
  // The host is its own workspace root, so no workspace above it is read.
  await writeFile(
    path.join(host, 'pnpm-workspace.yaml'),
    ['overrides:', ...overrides, ''].join('\n'),
  );
  await sh('pnpm', ['install', '--offline'], host);
}, SLOW);

afterAll(async () => {
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe('the packed tarball', () => {
  it('holds the dist/ the current sources compile to', async () => {
    const fresh = await compiled(path.join(work, 'fresh'));
    const shipped = packed.files
      .map((file) => file.path)
      .filter((file) => file.startsWith('dist/') && /\.(?:js|d\.ts)$/.test(file))
      .map((file) => file.slice('dist/'.length))
      .sort();
    expect(fresh).toContain('testing.server.js');
    expect(shipped, 'dist/ is stale: run `pnpm build`').toEqual(fresh);
    for (const file of fresh.filter((name) => name.startsWith('testing'))) {
      const [built, inDist] = await Promise.all([
        readFile(path.join(work, 'fresh', file), 'utf8'),
        readFile(path.join(PACKAGE, 'dist', file), 'utf8'),
      ]);
      expect(inDist, `dist/${file} is stale: run \`pnpm build\``).toBe(built);
    }
  });

  it('exports ./testing, and holds its types and default targets', () => {
    const entry = manifest.exports['./testing'];
    expect(entry).toEqual({
      types: './dist/testing.server.d.ts',
      default: './dist/testing.server.js',
    });
    const paths = new Set(packed.files.map((file) => file.path));
    expect(paths.has('dist/testing.server.js')).toBe(true);
    expect(paths.has('dist/testing.server.d.ts')).toBe(true);
  });
});

describe('a host of the installed tarball', () => {
  it(
    'drives a job and a run through @galanov-and-co/agent/testing on scripted answers',
    async () => {
      await writeFile(path.join(host, 'drive.mjs'), DRIVE);
      const out = JSON.parse(await sh(process.execPath, ['drive.mjs'], host)) as Record<
        string,
        unknown
      >;
      const installed = await realpath(path.join(host, 'node_modules', manifest.name));
      expect(String(out['resolved'])).toBe(`file://${installed}/dist/testing.server.js`);
      expect(out['id']).toMatch(/^image\.fake-media\.[0-9a-z]+\.1\.[A-Za-z0-9_-]+$/);
      expect(out['meta']).toMatchObject({
        provider: 'fake-media',
        endpoint: 'fake-image-high',
        providerJobId: 'job-1',
        category: 'image-high',
      });
      expect(out['state']).toEqual({
        status: 'finished',
        cost: { usd: 0.04, source: 'estimated' },
        url: 'https://files.example/fox.png',
      });
      expect(out['bytes']).toEqual([7, 7, 7]);
      // The scripted answers repeat their last: a job found again by its id reads finished.
      expect(out['again']).toBe('finished');
      expect(out['cancel']).toBe('transient');
      expect(out['calls']).toEqual(['submit', 'poll', 'poll', 'fetchFile', 'poll', 'cancel']);
      expect(out['prompt']).toBe('Draw a fox.');
      expect(out['text']).toBe('a fox, drawn');
      expect(out['sessions']).toBe(1);
    },
    SLOW,
  );

  it(
    'finds the export’s types under moduleResolution nodenext',
    async () => {
      await writeFile(path.join(host, 'types.ts'), TYPES);
      await writeFile(
        path.join(host, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            types: [],
            lib: ['es2023', 'dom'],
            module: 'nodenext',
            moduleResolution: 'nodenext',
          },
          files: ['types.ts'],
        }),
      );
      await sh(process.execPath, [TSC, '--project', 'tsconfig.json'], host);
      const listed = await sh(
        process.execPath,
        [TSC, '--project', 'tsconfig.json', '--listFilesOnly'],
        host,
      );
      expect(listed).toMatch(/@galanov-and-co\/agent\/dist\/testing\.server\.d\.ts$/m);
    },
    SLOW,
  );
});
