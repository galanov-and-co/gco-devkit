import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import * as entry from '../../src/server.js';

interface PackageJson {
  dependencies?: Record<string, string>;
}

const pkg = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as PackageJson;

// D14: every vendor dependency is an exact version, at least 7 days old when chosen.
const EXACT = /^\d+\.\d+\.\d+$/;

describe('package.json', () => {
  it('declares at least one dependency', () => {
    expect(Object.keys(pkg.dependencies ?? {}).length).toBeGreaterThan(0);
  });

  it.each(Object.entries(pkg.dependencies ?? {}))('pins %s exactly', (_name, version) => {
    expect(version).toMatch(EXACT);
  });
});

describe('the package entry (D29 S5, S9)', () => {
  it('exports the retry and cooldown constants', () => {
    expect(entry.RETRIES).toBe(3);
    expect(entry.RETRY_DELAYS_MS).toEqual([5000, 20_000, 60_000]);
    expect(entry.RETRY_JITTER).toBe(0.2);
    expect(entry.RETRY_AFTER_MAX_MS).toBe(120_000);
    expect(entry.RETRY_NOTE).toBe('Your previous turn was cut off by a vendor error. Continue it.');
    expect(entry.LIMIT_COOLDOWN_MS).toBe(3_600_000);
  });
});
