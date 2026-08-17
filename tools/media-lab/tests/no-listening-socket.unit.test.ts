import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * References reach fal by CDN upload. fal fetches from its own infrastructure
 * and cannot reach this machine, so a local server is not a fallback — it is a
 * design that silently cannot work. This is a claim about reference delivery,
 * so the scan is scoped to the two modules that touch the network and the
 * credential, not to all of `src/`.
 */
const SRC = path.resolve(import.meta.dirname, '..', 'src');

const REQUIRED_FILES = ['env.ts', 'fal.ts'];

const FORBIDDEN = [
  { name: 'http.createServer', pattern: /\bhttp\s*\.\s*createServer\b/ },
  { name: 'net.createServer', pattern: /\bnet\s*\.\s*createServer\b/ },
  { name: 'createServer (bare import)', pattern: /\bcreateServer\s*\(/ },
  { name: 'listen(', pattern: /\.\s*listen\s*\(/ },
];

describe('no listening socket', () => {
  it.each(REQUIRED_FILES)('src/%s exists', (file) => {
    // `src/fal.ts` is delivered by a separate work unit; this assertion is what
    // stops the scan below from passing vacuously before it lands.
    expect(existsSync(path.join(SRC, file))).toBe(true);
  });

  it.each(REQUIRED_FILES)('src/%s opens no listening socket', (file) => {
    const target = path.join(SRC, file);
    if (!existsSync(target)) {
      // The existence test above already failed for this file; fail here too
      // rather than reporting a clean scan of a file that was never read.
      expect.unreachable(`src/${file} is absent, so nothing was scanned`);
    }
    const source = readFileSync(target, 'utf8');
    for (const { name, pattern } of FORBIDDEN) {
      expect(pattern.test(source), `src/${file} must not call ${name}`).toBe(false);
    }
  });
});
