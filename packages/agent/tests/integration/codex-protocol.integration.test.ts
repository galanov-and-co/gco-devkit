// The committed Codex protocol types are the pinned binary's (D14; phase-4-codex.md step 2): `pnpm gen:codex-protocol`
// regenerates them into a temp dir, and any byte difference from src/harnesses/codex/protocol fails.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..', '..');
const committed = join(root, 'src', 'harnesses', 'codex', 'protocol');
const scratch = mkdtempSync(join(tmpdir(), 'codex-protocol-test-'));

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .sort();
}

describe('the generated Codex protocol', () => {
  it('regenerates byte for byte from the pinned binary', () => {
    execFileSync(process.execPath, [join(root, 'scripts', 'gen-codex-protocol.mjs'), scratch], {
      stdio: ['ignore', 'ignore', 'inherit'],
      timeout: 120_000,
    });
    const generated = files(scratch);
    const ours = files(committed).filter((path) => path !== 'package.json');
    expect(generated.length).toBeGreaterThan(500);
    expect(generated).toEqual(ours);
    const differing = generated.filter(
      (path) => !readFileSync(join(scratch, path)).equals(readFileSync(join(committed, path))),
    );
    expect(differing).toEqual([]);
  }, 120_000);

  it('keeps the CommonJS scope file that lets its extensionless imports compile', () => {
    expect(JSON.parse(readFileSync(join(committed, 'package.json'), 'utf8'))).toEqual({
      type: 'commonjs',
    });
  });
});
