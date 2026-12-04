/**
 * Reads the product's English catalog at vitest config time (Node.js context): the Worker's tests run in workerd,
 * which has no filesystem, so the keys reach them through Vite's `define`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The keys of `i18n/en.json` at the product root, the nearest directory up from `from` holding `.gco.spec.json`. */
export function productMessageKeys(from: string): string[] {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.gco.spec.json'))) {
      return Object.keys(
        JSON.parse(readFileSync(join(dir, 'i18n', 'en.json'), 'utf8')) as Record<string, unknown>,
      );
    }
    if (dirname(dir) === dir) throw new Error(`No .gco.spec.json above ${from}`);
  }
}
