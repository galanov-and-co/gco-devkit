import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { serverInternals } from '../../src/host.server.js';
import { RunFolder } from '../../src/run-folder.js';

const scratch = mkdtempSync(join(tmpdir(), 'agent-run-folder-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const { files } = serverInternals();

describe('the run folder, its paths joined as strings (D16, D29)', () => {
  it('is <root>/agent/<runId>, a root with a trailing slash included', () => {
    expect(new RunFolder(scratch, 'r1', files).path).toBe(join(scratch, 'agent', 'r1'));
    expect(new RunFolder(`${scratch}//`, 'r1', files).path).toBe(join(scratch, 'agent', 'r1'));
  });

  it('keeps only the base name, split on / and \\, and names a file with none "file"', () => {
    const folder = new RunFolder(scratch, 'r2', files);
    const data = new TextEncoder().encode('x');
    expect(folder.write('../up/notes.txt', data)).toBe(join(scratch, 'agent', 'r2', '1-notes.txt'));
    expect(folder.write('C:\\docs\\report.pdf', data)).toBe(
      join(scratch, 'agent', 'r2', '2-report.pdf'),
    );
    const unnamed = folder.write('dir/', data);
    expect(unnamed).toBe(join(scratch, 'agent', 'r2', '3-file'));
    expect(readFileSync(unnamed, 'utf8')).toBe('x');
  });

  it('writes a % in the name as _, which the edge build’s file system would refuse', () => {
    const folder = new RunFolder(scratch, 'r3', files);
    expect(folder.write('my%20notes 100%.txt', new Uint8Array([120]))).toBe(
      join(scratch, 'agent', 'r3', '1-my_20notes 100_.txt'),
    );
  });
});

describe('the server build’s read of a file a session names', () => {
  it('is handed the run’s signal: Node’s own read rejects with the abort', async () => {
    const path = join(scratch, 'reference.png');
    writeFileSync(path, 'x');
    await expect(files.readFile(path, AbortSignal.abort())).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(await files.readFile(path, new AbortController().signal)).toEqual(Buffer.from('x'));
  });
});
