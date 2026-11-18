import { existsSync } from 'node:fs';
import path from 'node:path';

/** The product root: the nearest directory at or above `from` holding `.gco.spec.json`, whose `i18n/` holds the catalogs. */
export function productRoot(from: string = process.cwd()): string {
  for (let dir = path.resolve(from); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.gco.spec.json'))) return dir;
  }
  throw new Error(`No .gco.spec.json at or above ${from}`);
}
