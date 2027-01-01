/**
 * A `globalSetup` for Vitest and Playwright: the run's temp folders go into one folder under the system temp
 * directory, removed when the run ends. Nothing else removes them: macOS deletes old files there, never the folders.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default function setup() {
  const folder = mkdtempSync(join(tmpdir(), 'tests-'));
  process.env.TMPDIR = folder;
  return () => rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
