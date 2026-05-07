import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');
const ORVAL_GEN_DIR = path.join(PACKAGE_ROOT, 'src', 'generated', 'orval');
const CLIENTS_GEN_DIR = path.join(PACKAGE_ROOT, 'src', 'generated', 'clients');

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
    });

    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${args.join(' ')} failed with code ${String(code)}`));
    });
  });
}

/**
 * Snapshot all .ts files under `dir` (recursively).
 *
 * Returns a Map from relative file path to file content. If the directory does
 * not exist, an empty Map is returned — this is valid when no clients have been
 * generated yet.
 */
async function readDirSnapshot(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir, { recursive: true });
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === 'ENOENT') {
      return new Map();
    }
    throw err;
  }
  const tsFiles = entries.filter((f) => f.endsWith('.ts')).sort();
  const snapshot = new Map();
  for (const file of tsFiles) {
    const content = await fs.readFile(path.join(dir, file), 'utf8');
    snapshot.set(file, content);
  }
  return snapshot;
}

/**
 * Compute the set of drifted file keys between two snapshots.
 * Includes files that were removed, added, or changed.
 */
function diffSnapshots(before, after) {
  const beforeKeys = [...before.keys()];
  const afterKeys = [...after.keys()];
  const missingFiles = beforeKeys.filter((k) => !after.has(k));
  const newFiles = afterKeys.filter((k) => !before.has(k));
  const changedFiles = beforeKeys.filter((k) => after.has(k) && before.get(k) !== after.get(k));
  return [...missingFiles, ...newFiles, ...changedFiles];
}

async function main() {
  const [orvalBefore, clientsBefore] = await Promise.all([
    readDirSnapshot(ORVAL_GEN_DIR),
    readDirSnapshot(CLIENTS_GEN_DIR),
  ]);

  await run('pnpm', ['run', 'openapi:codegen'], PACKAGE_ROOT);

  const [orvalAfter, clientsAfter] = await Promise.all([
    readDirSnapshot(ORVAL_GEN_DIR),
    readDirSnapshot(CLIENTS_GEN_DIR),
  ]);

  const orvalDrift = diffSnapshots(orvalBefore, orvalAfter).map((f) => `orval/${f}`);
  const clientsDrift = diffSnapshots(clientsBefore, clientsAfter).map((f) => `clients/${f}`);
  const driftedFiles = [...orvalDrift, ...clientsDrift];

  if (driftedFiles.length > 0) {
    throw new Error(
      `generated Workers OpenAPI artifacts are out of date (${driftedFiles.join(', ')}) — run \`pnpm openapi:codegen\``,
    );
  }

  console.log('generated Workers OpenAPI artifacts are up to date');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
