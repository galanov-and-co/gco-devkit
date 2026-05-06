import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Walk up from `startDir` to find a `package.json` that contains a `gco-scaffold` field.
 * Returns the directory containing that `package.json`, or throws if none is found.
 */
export async function findProjectRoot(startDir: string): Promise<string> {
  let dir = path.resolve(startDir);

   
  while (true) {
    const pkgPath = path.join(dir, 'package.json');

    try {
      const content = await readFile(pkgPath, 'utf-8');
      const pkg = JSON.parse(content) as Record<string, unknown>;

      if (pkg['gco-scaffold'] !== undefined) {
        return dir;
      }
    } catch {
      // file not found or not valid JSON — keep walking up
    }

    const parent = path.dirname(dir);
    if (parent === dir) {
      // reached filesystem root
      throw new Error(
        `Could not find a package.json with "gco-scaffold" field starting from: ${startDir}`,
      );
    }

    dir = parent;
  }
}
