#!/usr/bin/env node
/**
 * Installs one tool AND ITS WHOLE CLOSURE at the versions the consuming repository's
 * `pnpm-lock.yaml` records, into a directory outside every checkout, with no install script run.
 *
 * WHY A SLICE, NOT `npx --yes <tool>@<exact>`. `npx` pins the tool and nothing else: its own
 * dependencies resolve afresh from their ranges on the day of the deploy. For a tool whose
 * dependencies float (cf takes `@cloudflare/config`, `miniflare` and the rest by caret) the
 * deploy would then run code the repository never locked. The slice is the tool's subgraph of
 * the consumer's lockfile, so every package runs at the version and integrity the repository
 * resolved and reviewed.
 *
 * THE SLICE. The importer's entry for the tool, plus every importer dependency named in the
 * tool's peer suffix (`cf@1.2.0(@types/node@26.6.11)` takes `@types/node`), then the walk of
 * `dependencies` and `optionalDependencies` from there. Written as a one-importer project:
 * `package.json` holding those entries at their exact resolved versions and the consumer's
 * `packageManager`, and a lockfile holding the consumer's env document (the
 * `packageManagerDependencies` pnpm checks on a frozen install), its `settings`, the importer
 * with exact specifiers, and exactly the walked packages. `catalogs` and `overrides` are left
 * out: the importer names exact versions, so neither applies. A closure package the consumer
 * patches is refused, because the slice would install it unpatched.
 *
 * THE CONSUMER'S RELEASE-AGE POLICY COMES ALONG. pnpm checks every locked entry against
 * `minimumReleaseAge` even on a frozen install, so the slice carries the consumer's
 * `minimumReleaseAge*` and `trustPolicy*` keys from its `pnpm-workspace.yaml` (`policyOf`) and
 * nothing else from that file: a version the repository admitted by a dated exception installs,
 * and one it never admitted is refused here too.
 *
 * pnpm ITSELF comes from the consumer's `packageManager` (`pnpm@<version>+sha512.<hex>`), the way
 * Corepack fetches it: `npm pack pnpm@<version>` (which runs no script), the tarball's sha512
 * checked against that hash, then the package's own `bin/pnpm.mjs`. A `packageManager` with no
 * hash is refused rather than trusted.
 *
 * The install is `pnpm install --frozen-lockfile --ignore-scripts`: frozen, so a slice that
 * does not match its own lockfile fails instead of resolving; no scripts, so no lifecycle hook
 * of any closure package runs on a deploy runner. A second call in the same job with the same
 * slice reuses the install (the digest file beside it).
 *
 * Environment: WORKSPACE_ROOT, IMPORTER, TOOL, OUT_DIR (under RUNNER_TEMP or the OS temp
 * directory), PNPM_DIR (where pnpm is unpacked; default beside OUT_DIR). Prints the tool's bin
 * path on stdout and nothing else.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readEnvLockfile, readWantedLockfile, writeEnvLockfile, writeWantedLockfile } from '@pnpm/lockfile.fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export class ClosureError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ClosureError';
  }
}

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** `4.0.0(a@1)(b@2(c@3))` → `{ version: '4.0.0', peers: ['a@1', 'b@2(c@3)'] }`. */
export function splitRef(ref) {
  const open = ref.indexOf('(');
  if (open === -1) return { version: ref, peers: [] };
  const peers = [];
  let depth = 0;
  let start = -1;
  for (let i = open; i < ref.length; i += 1) {
    if (ref[i] === '(') {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ref[i] === ')') {
      depth -= 1;
      if (depth === 0) peers.push(ref.slice(start, i));
    }
  }
  return { version: ref.slice(0, open), peers };
}

/** The lockfile key of `name` resolved to `ref`; refuses a link, file, git or tarball reference. */
export function depPathOf(name, ref) {
  if (/^(link|file|workspace|git\+|https?):/.test(ref) || ref.includes('://')) {
    throw new ClosureError(`'${name}' resolves to '${ref}', which is not a registry package, so it cannot be sliced.`);
  }
  // An alias (`npm:other@1.0.0` in the manifest) is recorded as the other package's depPath.
  const at = ref.indexOf('@', 1);
  const paren = ref.indexOf('(');
  return at > 0 && (paren === -1 || at < paren) ? ref : `${name}@${ref}`;
}

/** The name in a `name@version(...)` depPath. */
function nameOf(depPath) {
  return depPath.slice(0, depPath.indexOf('@', 1));
}

function importerId(raw) {
  const trimmed = raw.replace(/^\.\//, '').replace(/\/+$/, '');
  return trimmed === '' || trimmed === '.' ? '.' : trimmed;
}

/**
 * The slice of `lockfile` (a `readWantedLockfile` object) that installs `tool` for `importerPath`.
 * Returns `{ lockfile, dependencies, closure }`: the slice's lockfile object, the
 * `package.json` devDependencies (name → exact version), and the sorted depPaths it holds.
 */
export function sliceLockfile(lockfile, importerPath, tool) {
  const id = importerId(importerPath);
  const importer = lockfile.importers?.[id];
  if (importer === undefined) {
    throw new ClosureError(
      `'${id}' is not a workspace importer, so '${tool}' cannot be installed for it. ` +
        `Importers present: ${Object.keys(lockfile.importers ?? {}).sort().join(', ') || '(none)'}.`,
    );
  }
  const declared = { ...importer.optionalDependencies, ...importer.dependencies, ...importer.devDependencies };
  const toolRef = declared[tool];
  if (toolRef === undefined) {
    throw new ClosureError(
      `importer '${id}' declares no '${tool}' in pnpm-lock.yaml, so it cannot be installed. ` +
        `Add '${tool}' to that package; there is no fallback version.`,
    );
  }

  // The tool, and each importer dependency its peer suffix names.
  const roots = new Map([[tool, String(toolRef)]]);
  for (const peer of splitRef(String(toolRef)).peers) {
    const name = nameOf(peer);
    if (declared[name] === undefined) {
      throw new ClosureError(`'${tool}' was resolved with the peer ${peer}, which importer '${id}' does not declare.`);
    }
    roots.set(name, String(declared[name]));
  }

  const packages = lockfile.packages ?? {};
  const seen = new Set();
  const queue = [...roots].map(([name, ref]) => depPathOf(name, ref));
  while (queue.length > 0) {
    const depPath = queue.shift();
    if (seen.has(depPath)) continue;
    const entry = packages[depPath];
    if (entry === undefined) throw new ClosureError(`pnpm-lock.yaml has no entry for ${depPath}, a package of '${tool}'s closure.`);
    seen.add(depPath);
    for (const [name, ref] of Object.entries({ ...entry.dependencies, ...entry.optionalDependencies })) {
      queue.push(depPathOf(name, String(ref)));
    }
  }
  const closure = [...seen].sort();

  const patched = Object.keys(lockfile.patchedDependencies ?? {});
  const patchedInClosure = closure.filter((depPath) =>
    patched.some((key) => key === nameOf(depPath) || key === splitDepPathVersion(depPath)),
  );
  if (patchedInClosure.length > 0) {
    throw new ClosureError(
      `the repository patches ${patchedInClosure.join(', ')}, part of '${tool}'s closure; the slice would install it unpatched.`,
    );
  }

  const dependencies = {};
  const devDependencies = {};
  const specifiers = {};
  for (const [name, ref] of roots) {
    const { version } = splitRef(ref);
    if (!EXACT_SEMVER.test(version)) {
      throw new ClosureError(`importer '${id}' resolves '${name}' to '${ref}', which is not an exact published version.`);
    }
    dependencies[name] = version;
    devDependencies[name] = ref;
    specifiers[name] = version;
  }

  const slice = {
    lockfileVersion: lockfile.lockfileVersion,
    importers: { '.': { specifiers, devDependencies } },
    packages: Object.fromEntries(closure.map((depPath) => [depPath, packages[depPath]])),
  };
  if (lockfile.settings !== undefined) slice.settings = lockfile.settings;
  return { lockfile: slice, dependencies, closure };
}

/** `name@version` without the peer suffix. */
function splitDepPathVersion(depPath) {
  return `${nameOf(depPath)}@${splitRef(depPath.slice(nameOf(depPath).length + 1)).version}`;
}

/** The release-age and trust keys of a `pnpm-workspace.yaml` text; `{}` when it has none. */
export function policyOf(text) {
  const parsed = text === undefined ? undefined : parseYaml(text);
  const policy = {};
  if (parsed === null || typeof parsed !== 'object') return policy;
  for (const [key, value] of Object.entries(parsed)) {
    if (/^(minimumReleaseAge|trustPolicy)/.test(key)) policy[key] = value;
  }
  return policy;
}

/** `pnpm@12.27.0+sha512.<hex>` → `{ version, sha512 }`; refuses anything else. */
export function parsePackageManager(value) {
  const match = /^pnpm@([^+\s]+)\+sha512\.([0-9a-f]{128})$/.exec(String(value ?? ''));
  if (match === null) {
    throw new ClosureError(
      `the repository's packageManager is ${JSON.stringify(value ?? null)}; it must be pnpm@<version>+sha512.<hex>, ` +
        'so the pnpm that installs the deploy tool is checked against the hash the repository recorded.',
    );
  }
  if (!EXACT_SEMVER.test(match[1])) throw new ClosureError(`packageManager names pnpm ${match[1]}, not an exact version.`);
  return { version: match[1], sha512: match[2] };
}

/** Throws unless the tarball's sha512 is `hex`. */
export function checkTarball(buffer, hex) {
  const actual = createHash('sha512').update(buffer).digest('hex');
  if (actual !== hex) {
    throw new ClosureError(`the pnpm tarball's sha512 is ${actual}, not the ${hex} the repository's packageManager records.`);
  }
}

/** Refuses an output directory outside the job's temporary directory. */
export function checkOutDir(outDir, tempRoots) {
  const resolved = path.resolve(outDir);
  const inside = tempRoots.some((root) => {
    const relative = path.relative(path.resolve(root), resolved);
    return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  });
  if (!inside) throw new ClosureError(`OUT_DIR ${resolved} is not under ${tempRoots.join(' or ')}.`);
  return resolved;
}

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
  if (result.status !== 0) {
    throw new ClosureError(
      `\`${[command, ...args].join(' ')}\` exited ${result.status ?? result.signal}: ` +
        `${(result.stderr || result.stdout || String(result.error ?? '')).trim().split('\n').slice(-5).join(' / ')}`,
    );
  }
  return result;
}

/** pnpm `version` unpacked in `dir`, checked against `sha512`; returns its `bin/pnpm.mjs`. */
export function fetchPnpm({ version, sha512 }, dir) {
  const bin = path.join(dir, 'package', 'bin', 'pnpm.mjs');
  const stamp = path.join(dir, '.gco-sha512');
  if (existsSync(bin) && existsSync(stamp) && readFileSync(stamp, 'utf8') === sha512) return bin;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const packed = run('npm', ['pack', `pnpm@${version}`, '--json', '--ignore-scripts'], { cwd: dir });
  const file = JSON.parse(packed.stdout)[0]?.filename;
  if (typeof file !== 'string') throw new ClosureError(`npm pack pnpm@${version} named no tarball.`);
  checkTarball(readFileSync(path.join(dir, file)), sha512);
  run('tar', ['-xzf', file], { cwd: dir });
  writeFileSync(stamp, sha512);
  return bin;
}

/** Writes the slice project into `outDir` and installs it. Returns the tool's bin path. */
export async function installClosure({ workspaceRoot, importer, tool, outDir, pnpmDir }) {
  const lockfile = await readWantedLockfile(workspaceRoot, { ignoreIncompatible: false, wantedVersions: ['9.0'] });
  if (lockfile === null) throw new ClosureError(`no pnpm-lock.yaml under ${workspaceRoot}.`);
  const envLockfile = await readEnvLockfile(workspaceRoot);
  const manifest = JSON.parse(readFileSync(path.join(workspaceRoot, 'package.json'), 'utf8'));
  const packageManager = parsePackageManager(manifest.packageManager);
  const { lockfile: slice, dependencies, closure } = sliceLockfile(lockfile, importer, tool);
  const workspaceFile = path.join(workspaceRoot, 'pnpm-workspace.yaml');
  const policy = policyOf(existsSync(workspaceFile) ? readFileSync(workspaceFile, 'utf8') : undefined);

  const pkg = { name: `gco-locked-${tool.replace(/[^a-z0-9-]/gi, '-')}`, private: true, packageManager: manifest.packageManager, devDependencies: dependencies };
  const digest = createHash('sha256').update(JSON.stringify({ pkg, slice, envLockfile, policy })).digest('hex');
  const bin = path.join(outDir, 'node_modules', '.bin', tool);
  const digestFile = path.join(outDir, '.gco-closure-digest');
  if (existsSync(bin) && existsSync(digestFile) && readFileSync(digestFile, 'utf8') === digest) {
    process.stderr.write(`Reusing the ${tool} closure installed earlier in this job (${closure.length} packages).\n`);
    return bin;
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  writeFileSync(path.join(outDir, 'pnpm-workspace.yaml'), Object.keys(policy).length > 0 ? stringifyYaml(policy) : '{}\n');
  await writeWantedLockfile(outDir, slice);
  if (envLockfile !== null) await writeEnvLockfile(outDir, envLockfile);

  const pnpm = fetchPnpm(packageManager, pnpmDir);
  const install = run(
    process.execPath,
    [pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', path.join(outDir, '.pnpm-store')],
    { cwd: outDir },
  );
  process.stderr.write(install.stdout);
  if (!existsSync(bin)) throw new ClosureError(`the install wrote no node_modules/.bin/${tool}.`);
  writeFileSync(digestFile, digest);
  process.stderr.write(`Installed ${tool} ${dependencies[tool]} and its closure (${closure.length} packages) from the repository's lockfile.\n`);
  return bin;
}

/** The package directories pnpm installed under `outDir/node_modules/.pnpm`. */
export function installedEntries(outDir) {
  const dir = path.join(outDir, 'node_modules', '.pnpm');
  return readdirSync(dir).filter((entry) => entry !== 'node_modules' && !entry.startsWith('lock'));
}

async function main() {
  const required = (name) => {
    const value = (process.env[name] ?? '').trim();
    if (value === '') throw new ClosureError(`${name} is required and was empty.`);
    return value;
  };
  const tempRoots = [process.env.RUNNER_TEMP, os.tmpdir()].filter((root) => root && existsSync(root)).map((root) => realpathSync(root));
  // Compared as real paths: the temp directory itself can sit behind a symlink (macOS's /var).
  const requested = path.resolve(required('OUT_DIR'));
  const parent = path.dirname(requested);
  const outDir = checkOutDir(existsSync(parent) ? path.join(realpathSync(parent), path.basename(requested)) : requested, tempRoots);
  const bin = await installClosure({
    workspaceRoot: required('WORKSPACE_ROOT'),
    importer: required('IMPORTER'),
    tool: required('TOOL'),
    outDir,
    pnpmDir: process.env.PNPM_DIR || path.join(path.dirname(outDir), 'gco-pnpm'),
  });
  process.stdout.write(`${bin}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    const text = error instanceof ClosureError ? error.message : String(error?.stack ?? error);
    process.stderr.write(`resolve-locked-tool: ${text}\n`);
    process.exit(1);
  });
}
