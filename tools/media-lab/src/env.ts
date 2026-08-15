/**
 * `FAL_KEY` loading, per contract.md §12.
 *
 * `node --env-file` cannot be used: the process is launched through a `bin`
 * shebang and Node rejects `--env-file` in `NODE_OPTIONS`. So the file is read
 * with `process.loadEnvFile(path)`, which **throws** when the path does not
 * exist — the commonest first-run case. That throw is caught here so a missing
 * file is the named exit, not a stack trace.
 *
 * This module never logs, prints or otherwise emits the credential, and no
 * refusal message carries a value — only the paths that were consulted.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { MediaLabError } from './errors.js';

/** Resolves to the package root from both `src/` (tests) and `dist/` (build). */
const PACKAGE_ROOT = path.resolve(import.meta.dirname, '..');

export interface LoadFalKeyOptions {
  /** Overrides `~` — for tests, which must never touch the real home directory. */
  homeDir?: string;
  /** Overrides `<toolDir>` — the package root by default. */
  toolDir?: string;
}

/**
 * The resolution order of contract §12, first existing file wins. Excludes the
 * already-set `process.env['FAL_KEY']` short-circuit, which reads no file at all.
 */
export function envFileCandidates(options: LoadFalKeyOptions = {}): string[] {
  const home = options.homeDir ?? homedir();
  const tool = options.toolDir ?? PACKAGE_ROOT;
  const explicit = process.env['MEDIA_LAB_ENV'];

  return [
    ...(explicit ? [explicit] : []),
    path.join(home, '.config', 'media-lab', '.env'),
    path.join(tool, '.env'),
  ];
}

/**
 * Returns the `FAL_KEY`, or throws `MediaLabError('E_NO_CREDENTIAL')` — exit 3.
 *
 * An already-set `process.env['FAL_KEY']` wins outright and no file is read, so an
 * exported shell variable works without any file existing. Otherwise the first
 * **existing** file on the order is the hit: a hit carrying no `FAL_KEY` refuses
 * rather than falling through, because "first hit wins" would otherwise mean
 * something different for a present-but-incomplete file than for a missing one.
 */
export function loadFalKey(options: LoadFalKeyOptions = {}): string {
  const exported = process.env['FAL_KEY'];
  if (exported) return exported;

  const candidates = envFileCandidates(options);

  for (const candidate of candidates) {
    try {
      process.loadEnvFile(candidate);
    } catch {
      // Missing is the ordinary case and moves to the next candidate; anything
      // else — unreadable, malformed — is a precondition failure on the same
      // credential, and gets the same named exit rather than a stack trace.
      if (!existsSync(candidate)) continue;
      throw noCredential(`could not read the env file at ${candidate}`, candidates);
    }

    const key = process.env['FAL_KEY'];
    if (key) return key;

    throw noCredential(`${candidate} sets no FAL_KEY`, candidates);
  }

  throw noCredential('no env file exists on the resolution order', candidates);
}

function noCredential(reason: string, candidates: string[]): MediaLabError {
  return new MediaLabError(
    'E_NO_CREDENTIAL',
    [
      `FAL_KEY is not available: ${reason}.`,
      'Export FAL_KEY, or write it into one of these paths (first hit wins):',
      ...candidates.map((candidate, index) => `  ${index + 1}. ${candidate}`),
    ].join('\n'),
  );
}
