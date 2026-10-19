/**
 * Runs `runCheck` (src/build-check.ts) on `process.argv[2]` with a fake build chosen by `$FAKE_BUILD`, and exits with
 * the code it returns — the states of `openapi-build --check` a real redocly cannot be made to reach on demand.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

import { register } from 'tsx/esm/api';

register();

const { runCheck } = await import('../../../build-check.ts');

const BUILDS = {
  /** Rewrites dist/ the way the real build starts (clean, then bundle), then fails partway. */
  'fail-partway': async (packageDir) => {
    const dist = path.join(packageDir, 'dist');
    await fs.rm(dist, { recursive: true, force: true });
    await fs.mkdir(path.join(dist, 'nested'), { recursive: true });
    await fs.writeFile(path.join(dist, 'nested', 'half.yaml'), 'openapi: 3.0.3\n');
    throw new Error('fake bundle failed');
  },
  /** Rewrites dist/, and empties the temp directory the snapshot lives in, as a TMPDIR reaper does. */
  'lose-snapshot': async (packageDir) => {
    const dist = path.join(packageDir, 'dist');
    await fs.writeFile(path.join(dist, 'new.yaml'), 'openapi: 3.0.3\n');
    for (const entry of await fs.readdir(process.env.TMPDIR)) {
      await fs.rm(path.join(process.env.TMPDIR, entry), { recursive: true, force: true });
    }
  },
  /**
   * Rewrites dist/, then makes the restore's removal of dist/ fail partway, as a subdirectory the user cannot write
   * does: one file goes, then the removal throws. Injected, because a chmod is no obstacle to a root runner.
   */
  'fail-rm': (packageDir) => failRm(packageDir, { tempToo: false }),
  /** As `fail-rm`, and the removal of the check's own temp directory fails too. */
  'fail-rm-temp-too': (packageDir) => failRm(packageDir, { tempToo: true }),
};

async function failRm(packageDir, { tempToo }) {
  const dist = path.join(packageDir, 'dist');
  await fs.mkdir(dist, { recursive: true });
  await fs.writeFile(path.join(dist, 'new.yaml'), 'openapi: 3.0.3\n');
  const rm = fs.rm;
  fs.rm = async (target, options) => {
    if (tempToo && target.startsWith(process.env.TMPDIR)) {
      throw Object.assign(new Error(`EACCES: permission denied, rmdir '${target}'`), { code: 'EACCES' });
    }
    if (target !== dist) return rm(target, options);
    await rm(path.join(dist, 'alpha.yaml'), { force: true });
    throw Object.assign(new Error(`EACCES: permission denied, rmdir '${dist}/locked'`), { code: 'EACCES' });
  };
}

process.exit(await runCheck(process.argv[2], BUILDS[process.env.FAKE_BUILD]));
