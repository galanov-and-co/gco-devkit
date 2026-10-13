// A throwaway host of packed tarballs, for the tests that prove a package as a host installs it: `pnpm pack` makes
// the tarball the registry would serve, and a host in a temp dir installs it. Unit tests import `src/` and cannot see
// a broken `exports` map, a file missing from `files` or a type that does not cross a package boundary; a host can.
//
// `pnpm pack` runs with scripts off, so it packs the `dist/` a build left (`pnpm build` comes first); `fresh` is what
// the current sources compile to, for a test to compare the tarball against, so a stale build fails instead of being
// tested.
//
// A host installs offline: each tarball is a `file:` dependency, and each dependency of a packed package is linked
// to that package's own installed copy by an override in the host's own `pnpm-workspace.yaml`, so nothing is read
// from a store or the network.
import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const require = createRequire(import.meta.url);

export const TSC = require.resolve('typescript/lib/tsc.js');
export const SLOW = 180_000;

/** The core's own directory, for a harness package's test to pack beside its own. */
export const CORE = path.join(import.meta.dirname, '../..');

export interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly exports: Record<string, Record<string, unknown>>;
  readonly dependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
}

export interface Packed {
  readonly dir: string;
  readonly manifest: Manifest;
  readonly filename: string;
  /** The tarball's file paths. */
  readonly paths: ReadonlySet<string>;
}

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs a command and gives its exit code with what it printed; never throws on a non-zero exit. */
export async function ran(command: string, args: readonly string[], cwd: string): Promise<Ran> {
  try {
    const { stdout, stderr } = await run(command, args, { cwd, maxBuffer: 64 * 1024 * 1024 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: string; stderr?: string; message: string };
    if (typeof failed.code !== 'number') throw error;
    return { code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

/** Runs a command that must succeed, and gives what it printed. */
export async function sh(command: string, args: readonly string[], cwd: string): Promise<string> {
  const out = await ran(command, args, cwd);
  if (out.code !== 0)
    throw new Error(
      `${command} ${args.join(' ')} exited ${String(out.code)} in ${cwd}\n${out.stdout}\n${out.stderr}`,
    );
  return out.stdout;
}

/** Packs the package at `dir` into `work`, scripts off. */
export async function pack(dir: string, work: string): Promise<Packed> {
  const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8')) as Manifest;
  const packed = JSON.parse(
    await sh(
      'pnpm',
      ['pack', '--config.ignore-scripts=true', '--pack-destination', work, '--json'],
      dir,
    ),
  ) as { filename: string; files: { path: string }[] };
  return {
    dir,
    manifest,
    filename: packed.filename,
    paths: new Set(packed.files.map((file) => file.path)),
  };
}

/** The relative paths of the `.js` and `.d.ts` files under `dir`, sorted. */
async function compiled(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(?:js|d\.ts)$/.test(entry.name))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .sort();
}

/**
 * What a tarball ships of `dist/` beside what the package's sources compile to now, into `<work>/<name>`: the
 * `.js` and `.d.ts` paths of each, and each entry file's text in the package's own `dist/` and as compiled now.
 */
export async function fresh(
  packed: Packed,
  work: string,
  name: string,
): Promise<{ shipped: string[]; built: string[]; stale: string[] }> {
  const out = path.join(work, name);
  await sh(process.execPath, [TSC, '--project', 'tsconfig.json', '--outDir', out], packed.dir);
  const built = await compiled(out);
  const shipped = [...packed.paths]
    .filter((file) => file.startsWith('dist/') && /\.(?:js|d\.ts)$/.test(file))
    .map((file) => file.slice('dist/'.length))
    .sort();
  const stale: string[] = [];
  for (const file of built.filter((entry) => !entry.includes('/'))) {
    const [now, inDist] = await Promise.all([
      readFile(path.join(out, file), 'utf8'),
      readFile(path.join(packed.dir, 'dist', file), 'utf8').catch(() => undefined),
    ]);
    if (now !== inDist) stale.push(file);
  }
  return { shipped, built, stale };
}

/** A host at `<work>/<name>` with the tarballs installed, offline. Returns its directory. */
export async function hostOf(
  work: string,
  name: string,
  tarballs: readonly Packed[],
): Promise<string> {
  const host = path.join(work, name);
  await mkdir(host);
  const overrides = new Map<string, string>();
  for (const { dir, manifest } of tarballs)
    for (const dependency of Object.keys(manifest.dependencies ?? {}))
      overrides.set(
        dependency,
        `link:${await realpath(path.join(dir, 'node_modules', dependency))}`,
      );
  await writeFile(
    path.join(host, 'package.json'),
    `${JSON.stringify(
      {
        name,
        private: true,
        type: 'module',
        dependencies: Object.fromEntries(
          tarballs.map(({ manifest, filename }) => [manifest.name, `file:${filename}`]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  // The host is its own workspace root, so no workspace above it is read.
  await writeFile(
    path.join(host, 'pnpm-workspace.yaml'),
    [
      'overrides:',
      ...[...overrides].map(
        ([dependency, link]) => `  ${JSON.stringify(dependency)}: ${JSON.stringify(link)}`,
      ),
      '',
    ].join('\n'),
  );
  await sh('pnpm', ['install', '--offline'], host);
  return host;
}

/** Type-checks `source` as the host's `<file>` under `moduleResolution: nodenext`, and lists the files it read. */
export async function typeCheck(host: string, file: string, source: string): Promise<Ran> {
  await writeFile(path.join(host, file), source);
  const project = `tsconfig.${path.basename(file, '.ts')}.json`;
  await writeFile(
    path.join(host, project),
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
      files: [file],
    }),
  );
  return ran(
    process.execPath,
    [TSC, '--project', project, '--listFiles', '--pretty', 'false'],
    host,
  );
}
