/**
 * Every `@formatjs/*` peer admits its whole major line, from `M.0.0`. A consumer
 * that pins an older release of the same major under `strictPeerDependencies`
 * must still resolve this package: 2.4.0's `^7.8.0` for intl-datetimeformat
 * failed nightale's 7.5.2 with ERR_PNPM_PEER_DEP_ISSUES. The tested versions are
 * the exact devDependency pins, which must sit inside the peer's major line;
 * the README says which versions are recommended and why.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
  peerDependencies: Record<string, string>;
  peerDependenciesMeta: Record<string, { optional?: boolean }>;
  devDependencies: Record<string, string>;
};

const formatjsPeers = Object.entries(manifest.peerDependencies).filter(([name]) => name.startsWith('@formatjs/'));

describe('FormatJS peer ranges', () => {
  it('covers the seven FormatJS peers', () => {
    expect(formatjsPeers.map(([name]) => name).sort()).toEqual([
      '@formatjs/intl-datetimeformat',
      '@formatjs/intl-getcanonicallocales',
      '@formatjs/intl-listformat',
      '@formatjs/intl-locale',
      '@formatjs/intl-numberformat',
      '@formatjs/intl-pluralrules',
      '@formatjs/intl-relativetimeformat',
    ]);
  });

  it.each(formatjsPeers)('%s admits its major line from M.0.0 (%s)', (_name, range) => {
    expect(range).toMatch(/^\^[1-9]\d*\.0\.0$/);
  });

  it.each(formatjsPeers)('%s stays optional', (name) => {
    expect(manifest.peerDependenciesMeta[name]?.optional).toBe(true);
  });

  it.each(formatjsPeers)('%s is tested at an exact version inside its peer major', (name, range) => {
    const tested = manifest.devDependencies[name];
    expect(tested).toMatch(/^\d+\.\d+\.\d+$/);
    expect(tested?.split('.')[0]).toBe(range.slice(1).split('.')[0]);
  });
});
