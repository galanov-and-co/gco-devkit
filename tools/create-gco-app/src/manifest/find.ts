import { access } from 'node:fs/promises';
import path from 'node:path';

export const SPEC_FILENAME = '.gco.spec.json';

/**
 * Walk up from `startDir` to find a directory containing `.gco.spec.json`.
 * Returns the directory containing that file, or throws if none is found.
 */
export async function findProjectRoot(startDir: string): Promise<string> {
  let dir = path.resolve(startDir);


  while (true) {
    const specPath = path.join(dir, SPEC_FILENAME);

    try {
      await access(specPath);
      return dir;
    } catch {
      // file not found — keep walking up
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new Error(
        `Could not find ${SPEC_FILENAME} starting from: ${startDir}`,
      );
    }

    dir = parent;
  }
}
