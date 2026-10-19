/**
 * `openapi:codegen:check`: fail when the committed generated OpenAPI artifacts differ from what codegen writes now.
 *
 * Codegen writes to fixed paths under this package, so the check snapshots every entry under the generated roots
 * (any file type: prettier and orval are not limited to `.ts`), runs `pnpm run openapi:codegen` in place, compares,
 * and then puts the tree back exactly as it found it — on drift, on success, on a codegen failure and on SIGHUP,
 * SIGINT or SIGTERM. A check that left the regenerated files behind would read green on its own output the next time
 * it ran.
 *
 * Exit codes: 0 no drift; 1 drift, codegen failed, or the check refused to start (a symlink or other non-file entry
 * under a generated root, or a snapshot that could not be read — codegen never ran); 2 the restore itself failed (the
 * tree may be left modified, and the message says so); 129 SIGHUP; 130 SIGINT; 143 SIGTERM. A SIGKILL cannot be
 * caught, so it leaves whatever codegen wrote.
 *
 * Signals: the check restores on the signals it receives itself. Run as `pnpm run openapi:codegen:check`, a signal
 * sent to pnpm alone is pnpm's to relay, and nothing here can change that. Without a terminal, pnpm 11.27.1 and
 * later start the script in a process group of its own and relay only SIGINT and SIGTERM, so a SIGHUP to pnpm never
 * reaches the check; pnpm 11.28.5 also SIGKILLs that group once pnpm has died, which leaves the regenerated files in
 * place. The same holds for the `pnpm run openapi:codegen` this check runs, so it forwards a SIGHUP to it as SIGTERM.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const GENERATED_ROOTS = [
  { label: 'orval', dir: path.join(PACKAGE_ROOT, 'src', 'generated', 'orval') },
  { label: 'clients', dir: path.join(PACKAGE_ROOT, 'src', 'generated', 'clients') },
];
const SIGNAL_EXIT_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
/** What a signal is forwarded to codegen as: its `pnpm run` relays SIGINT and SIGTERM to the script, not SIGHUP. */
const FORWARDED_AS = { SIGHUP: 'SIGTERM', SIGINT: 'SIGINT', SIGTERM: 'SIGTERM' };

/** The signal that stopped the check, once one has. */
let interruptedBy;
/** The running codegen, which a signal is forwarded to. */
let codegen;

for (const signal of Object.keys(SIGNAL_EXIT_CODES)) {
  process.on(signal, () => {
    // A second signal changes nothing: the restore that follows the first one must finish.
    interruptedBy ??= signal;
    codegen?.kill(FORWARDED_AS[signal]);
  });
}

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    codegen = spawn(command, args, { cwd, stdio: 'inherit' });
    codegen.on('error', (error) => {
      codegen = undefined;
      reject(new Error(`${command} ${args.join(' ')} could not start: ${error.message}`));
    });
    codegen.on('exit', (code, signal) => {
      codegen = undefined;
      if (code === 0) {
        resolve();
        return;
      }
      const how = signal === null ? `code ${String(code)}` : `signal ${signal}`;
      reject(new Error(`${command} ${args.join(' ')} failed with ${how}`));
    });
  });
}

function isENOENT(error) {
  return /** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT';
}

async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (isENOENT(error)) return false;
    throw error;
  }
}

/**
 * Every entry under `dir`, keyed by path relative to it (`dir` itself under ''): files with their bytes and mode,
 * directories with their mode, anything else (a symlink, a socket) as `other`. `null` when `dir` does not exist.
 */
async function readTree(dir) {
  if (!(await exists(dir))) return null;
  const entries = new Map([['', { kind: 'dir', mode: (await fs.lstat(dir)).mode }]]);
  async function walk(current) {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const key = path.relative(dir, full);
      const stat = await fs.lstat(full);
      if (stat.isDirectory()) {
        entries.set(key, { kind: 'dir', mode: stat.mode });
        await walk(full);
      } else if (stat.isFile()) {
        entries.set(key, { kind: 'file', mode: stat.mode, content: await fs.readFile(full) });
      } else {
        entries.set(key, { kind: 'other' });
      }
    }
  }
  await walk(dir);
  return entries;
}

/** The highest directory on the path to `dir` that does not exist yet, which is what codegen would create. */
async function firstMissingAncestor(dir) {
  let missing = null;
  for (let current = dir; current !== PACKAGE_ROOT; current = path.dirname(current)) {
    if (await exists(current)) break;
    missing = current;
  }
  return missing;
}

/**
 * The generated roots as they are before codegen runs. Codegen writes no symlink or special file, and the restore
 * could not put one back faithfully, so a tree holding one is refused before anything is written.
 */
async function snapshot() {
  const roots = await Promise.all(
    GENERATED_ROOTS.map(async (root) => ({
      ...root,
      before: await readTree(root.dir),
      createdFrom: await firstMissingAncestor(root.dir),
    })),
  );
  for (const root of roots) {
    for (const [key, entry] of root.before ?? []) {
      if (entry.kind === 'other') {
        throw new Error(
          `${root.label}/${key} is neither a file nor a directory; refusing to check`,
        );
      }
    }
  }
  return roots;
}

function sameEntry(a, b) {
  if (a === undefined || b === undefined || a.kind !== b.kind || a.kind === 'other') return false;
  return a.kind === 'dir' || a.content.equals(b.content);
}

/**
 * Files (and anything else that is not a directory) that were removed, added or changed, as `<label>/<path>`.
 * Directories carry no content of their own, and git tracks none, so a created or removed empty one is not drift.
 */
function drifted(root, after) {
  const before = root.before ?? new Map();
  const now = after ?? new Map();
  const files = (tree) => [...tree].filter(([, entry]) => entry.kind !== 'dir').map(([key]) => key);
  const names = new Set([...files(before), ...files(now)]);
  return [...names]
    .filter((key) => !sameEntry(before.get(key), now.get(key)))
    .sort()
    .map((key) => `${root.label}/${key}`);
}

/** Put `root` back as the snapshot found it, touching only the entries that differ. */
async function restore(root) {
  if (root.before === null) {
    if (root.createdFrom !== null) await fs.rm(root.createdFrom, { recursive: true, force: true });
    return;
  }
  const now = (await readTree(root.dir)) ?? new Map();
  for (const [key, entry] of now) {
    const was = root.before.get(key);
    if (was === undefined || was.kind !== entry.kind) {
      await fs.rm(path.join(root.dir, key), { recursive: true, force: true });
      now.delete(key);
    }
  }
  // Parents before children: a key sorts after every key that is a prefix of it.
  for (const [key, was] of [...root.before].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const target = path.join(root.dir, key);
    const current = now.get(key);
    if (was.kind === 'dir') {
      await fs.mkdir(target, { recursive: true });
    } else if (!sameEntry(was, current)) {
      await fs.writeFile(target, was.content);
    }
    if (current?.mode !== was.mode) await fs.chmod(target, was.mode);
  }
}

/** Restores every root; returns false, having said why, when any restore failed. */
async function restoreAll(roots) {
  let restored = true;
  for (const root of roots) {
    try {
      await restore(root);
    } catch (error) {
      restored = false;
      console.error(
        `could not restore src/generated/${root.label}/; it may be left as codegen wrote it — check \`git status\`: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  return restored;
}

/** Runs codegen and compares; never throws, so the restore always follows. */
async function regenerate(roots) {
  try {
    if (interruptedBy === undefined) await run('pnpm', ['run', 'openapi:codegen'], PACKAGE_ROOT);
    if (interruptedBy !== undefined) return {};
    const after = await Promise.all(roots.map((root) => readTree(root.dir)));
    return { drift: roots.flatMap((root, i) => drifted(root, after[i])) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

async function main() {
  const roots = await snapshot();
  const outcome = await regenerate(roots);
  const restored = await restoreAll(roots);
  const state = restored
    ? 'the generated artifacts are restored'
    : 'the generated artifacts are NOT restored';

  if (interruptedBy !== undefined) {
    console.error(`openapi:codegen:check interrupted by ${interruptedBy}; ${state}`);
    process.exit(restored ? SIGNAL_EXIT_CODES[interruptedBy] : 2);
  }
  if (outcome.error !== undefined) {
    console.error(`${outcome.error}; ${state}`);
  } else if (outcome.drift.length > 0) {
    console.error(
      `generated Workers OpenAPI artifacts are out of date (${outcome.drift.join(', ')}) — run \`pnpm openapi:codegen\``,
    );
  } else {
    console.log('generated Workers OpenAPI artifacts are up to date');
  }
  if (!restored) process.exit(2);
  if (outcome.error !== undefined || outcome.drift.length > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
