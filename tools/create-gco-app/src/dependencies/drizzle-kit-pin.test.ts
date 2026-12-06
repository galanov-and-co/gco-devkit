import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * create-gco-app's own `drizzle-kit` devDependency is an exact version that satisfies the scaffold catalog's
 * `drizzle-kit` spec, which is equality once the catalog pins it exactly.
 *
 * WHY. The host's object post-step (`templates/components/worker/durable-object/scripts/object-post-step.mjs`) imports
 * `drizzle-kit/api`, and `acceptance/tests/devkit-object-post-step.unit.test.ts` runs it in place, resolving that
 * import through this package. Its fixtures are what drizzle-kit 0.31.11 wrote; a catalog that moves ahead turns this
 * red until the pin moves with it and `acceptance/fixtures/object-post-step/capture.mjs` captures them again.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_JSON = path.resolve(HERE, '../../package.json');
const CATALOG = path.resolve(HERE, '../../dependencies/pnpm/pnpm-workspace.yaml');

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
  return line
    ?.split(':')
    .slice(1)
    .join(':')
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

function pinHolds(pin: string, spec: string): boolean {
  return parse(pin) !== undefined && satisfies(pin, spec);
}

describe('drizzle-kit pin', () => {
  const pin =
    (
      JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as {
        devDependencies?: Record<string, string>;
      }
    ).devDependencies?.['drizzle-kit'] ?? '';
  const spec = catalogSpec(readFileSync(CATALOG, 'utf8'), 'drizzle-kit') ?? '';

  it('is required, exact and satisfies the scaffold catalog', () => {
    expect(spec).not.toBe('');
    expect(pin, "create-gco-app's devDependencies have no drizzle-kit").not.toBe('');
    expect(
      parse(pin),
      `create-gco-app's drizzle-kit "${pin}" is not an exact version`,
    ).toBeDefined();
    expect(
      pinHolds(pin, spec),
      `create-gco-app pins drizzle-kit ${pin}; the scaffold catalog names ${spec}`,
    ).toBe(true);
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
