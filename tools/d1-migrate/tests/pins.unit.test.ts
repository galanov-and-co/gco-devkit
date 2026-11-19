/**
 * d1-migrate's tests run the drizzle-kit a scaffold resolves: its pin is an exact version that
 * satisfies the scaffold catalog's drizzle-kit spec, which is equality once the catalog pins it
 * exactly. A catalog that moves ahead turns this red until the pin moves with it.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { PACKAGE_DIR } from './helpers.js';

const CATALOG = path.join(PACKAGE_DIR, '..', 'create-gco-app', 'dependencies', 'pnpm', 'pnpm-workspace.yaml');

type Version = [number, number, number];

function parse(version: string): Version | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function compare(a: Version, b: Version): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Whether exact `version` satisfies `spec`: an exact version, `^x.y.z` or `~x.y.z`. */
function satisfies(version: string, spec: string): boolean {
  const v = parse(version);
  const operator = /^[\^~]/.exec(spec)?.[0] ?? '';
  const base = parse(spec.slice(operator.length));
  if (!v || !base) return false;
  if (operator === '') return compare(v, base) === 0;
  if (compare(v, base) < 0) return false;
  if (operator === '~') return v[0] === base[0] && v[1] === base[1];
  if (base[0] > 0) return v[0] === base[0];
  if (base[1] > 0) return v[0] === 0 && v[1] === base[1];
  return v[0] === 0 && v[1] === 0 && v[2] === base[2];
}

function catalogSpec(yaml: string, name: string): string | undefined {
  const line = yaml.split('\n').find((l) => new RegExp(`^\\s+'?${name}'?:\\s`).test(l));
  return line?.split(':').slice(1).join(':').trim().replace(/^['"]|['"]$/g, '');
}

function pinHolds(pin: string, spec: string): boolean {
  return parse(pin) !== undefined && satisfies(pin, spec);
}

describe('drizzle-kit pin', () => {
  const pin = (JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  }).devDependencies['drizzle-kit'] ?? '';
  const spec = catalogSpec(readFileSync(CATALOG, 'utf8'), 'drizzle-kit') ?? '';

  it('is exact and satisfies the scaffold catalog', () => {
    expect(spec).not.toBe('');
    expect(parse(pin), `d1-migrate's drizzle-kit "${pin}" is not an exact version`).toBeDefined();
    expect(pinHolds(pin, spec), `d1-migrate pins drizzle-kit ${pin}; the scaffold catalog names ${spec}`).toBe(true);
  });

  it('is seen red when the catalog is one patch ahead', () => {
    const [major, minor, patch] = parse(pin) ?? [0, 0, 0];
    const ahead = `${major}.${minor}.${patch + 1}`;
    expect(pinHolds(pin, ahead)).toBe(false);
    expect(pinHolds(pin, `^${ahead}`)).toBe(false);
    expect(pinHolds(pin, pin)).toBe(true);
    expect(pinHolds(`^${pin}`, spec)).toBe(false);
  });
});
