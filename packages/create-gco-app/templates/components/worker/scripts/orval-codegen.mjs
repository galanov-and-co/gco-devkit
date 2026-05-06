/**
 * Orval codegen wrapper.
 *
 * 1. Runs orval to regenerate src/generated/orval/edge.zod.ts from dist/edge.yaml.
 * 2. Runs openapi-typescript to emit src/generated/orval/edge.types.ts from dist/edge.yaml.
 * 3. Invokes the strict contract generator to emit edge.strict.gen.ts.
 * 4. Formats all generated files with Prettier.
 */
import path from 'node:path';
import { spawn } from 'node:child_process';

const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');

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

const ORVAL_GEN_DIR = path.join(PACKAGE_ROOT, 'src', 'generated', 'orval');
// Absolute paths anchored to PACKAGE_ROOT so the script is safe to run from any cwd.
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../../..');
const EDGE_SPEC = path.join(REPO_ROOT, 'packages', 'openapi', 'dist', 'edge.yaml');

const EDGE_TYPES_OUTPUT = path.join(ORVAL_GEN_DIR, 'edge.types.ts');

async function main() {
  await run('pnpm', ['exec', 'orval', '--config', 'orval.config.ts'], PACKAGE_ROOT);

  // Run openapi-typescript via the installed @galanov-and-co/openapi-toolkit package
  await run(
    'pnpm',
    ['exec', 'openapi-typescript', EDGE_SPEC, '-o', EDGE_TYPES_OUTPUT],
    PACKAGE_ROOT,
  );

  await run(
    'pnpm',
    [
      'exec',
      'openapi-workers-strict-gen',
      '--spec',
      EDGE_SPEC,
      '--zod-import',
      './edge.zod.js',
      '--env-import',
      '../../env.js',
      '--output',
      path.join(ORVAL_GEN_DIR, 'edge.strict.gen.ts'),
    ],
    PACKAGE_ROOT,
  );

  await run('pnpm', ['prettier', '--write', 'src/generated/orval/'], PACKAGE_ROOT);
  console.log('Orval codegen complete. Strict contract generated.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
