/**
 * The `openapi-check-origin` bin runs `configure({ origin })`'s own check from a shell, so a workflow that
 * validates an origin refuses exactly what the client refuses (the Android E2E workflow's `api-origin`).
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const BIN = path.resolve(import.meta.dirname, '..', '..', 'bin', 'openapi-check-origin.mjs');

function run(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('openapi-check-origin', () => {
  it('accepts an origin the client accepts, and prints nothing', () => {
    expect(run('https://app.test:8443')).toEqual({ status: 0, stdout: '', stderr: '' });
  });

  it("refuses an origin the client refuses, with the client's whole message", () => {
    expect(run('https://app.test:443')).toEqual({
      status: 1,
      stdout: '',
      stderr:
        'configure({ origin }) takes scheme://host[:port] over http or https, with no credentials, path, query, ' +
        'fragment or whitespace, or a form the URL parser rewrites, such as a default port, a non-ASCII host or a ' +
        'numeric shorthand: https://app.test:443\n',
    });
  });

  it('refuses anything but one argument', () => {
    expect(run()).toEqual({
      status: 2,
      stdout: '',
      stderr: 'Usage: openapi-check-origin <origin>\n',
    });
    expect(run('https://a.test', 'https://b.test')).toEqual({
      status: 2,
      stdout: '',
      stderr: 'Usage: openapi-check-origin <origin>\n',
    });
  });
});
