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
  /**
   * The environment §12's two inputs are read from — `$FAL_KEY` and
   * `$MEDIA_LAB_ENV`. Defaults to `process.env`, so behaviour is unchanged
   * where it is omitted.
   *
   * It exists because both of §12's inputs were process-global reads on a path
   * with no seam, while §1's `$MEDIA_LAB_STUDY` was injectable from
   * `CliOptions.env` in the same invocation — so an in-process caller could
   * supply a study but not a credential, and had to mutate process-global state
   * to say anything about one. That is not academic: three separate credential
   * probes in this phase produced wrong answers because the probe had to
   * control the process environment instead of passing a value, and the §12
   * amendment made it worse by adding a second authoritative, non-falling-
   * through process-global read on the same unreachable path.
   *
   * **What this object does and does not decide.** It supplies §12's two
   * *inputs*: the already-set-`FAL_KEY` short-circuit, and the override path.
   * It is **not** where a file's key comes back: `process.loadEnvFile` is
   * Node's only `.env` reader here (see the module header) and it writes into
   * `process.env`, so a key read from a file is read back from `process.env`
   * and this object never gains a `FAL_KEY`. Passing `env: {}` over a home file
   * that carries a key therefore returns **that file's key** — a file-based
   * credential still resolves, which is the whole resolution order working.
   * What the injected env changes is which *ambient* value is authoritative:
   * see {@link readEnvFileKey}, which removes the process's own `FAL_KEY`
   * across the load so a suppressed env cannot read it back as if a file had
   * supplied it, and restores it exactly afterwards.
   */
  env?: Record<string, string | undefined>;
}

/**
 * The resolution order of contract §12. Excludes the already-set
 * `process.env['FAL_KEY']` short-circuit, which reads no file at all.
 *
 * **The order is not uniform, and this list cannot express the difference.**
 * §12: "Candidates 2 and 3 fall through when absent; candidate 1 never does."
 * When `$MEDIA_LAB_ENV` is set it is `[0]` and it is *authoritative* — a path
 * that does not exist is `E_NO_CREDENTIAL`, not a reason to try `[1]`. This
 * function answers "which paths are on the order", which is what a refusal
 * message needs; {@link loadFalKey} owns which of them may be skipped.
 *
 * An earlier version of this docblock said "first existing file wins", which
 * described the whole order and was true of only two thirds of it.
 *
 * **An empty `$MEDIA_LAB_ENV` is *unset*** and puts no entry on the order. An
 * empty value names no file, so it cannot be authoritative about one: refusing
 * on it would break every shell that exports the variable empty, and carrying
 * it as a candidate would resolve the process's working directory. This is the
 * same reading `$MEDIA_LAB_STUDY` (§1) gives an empty value, so the tool has
 * one rule for both of its environment overrides.
 */
export function envFileCandidates(options: LoadFalKeyOptions = {}): string[] {
  const home = options.homeDir ?? homedir();
  const tool = options.toolDir ?? PACKAGE_ROOT;
  const explicit = (options.env ?? process.env)['MEDIA_LAB_ENV'];

  return [
    ...(explicit ? [explicit] : []),
    path.join(home, '.config', 'media-lab', '.env'),
    path.join(tool, '.env'),
  ];
}

/**
 * Returns the `FAL_KEY`, or throws `MediaLabError('E_NO_CREDENTIAL')` — exit 3.
 *
 * An already-set `process.env['FAL_KEY']` wins outright and no file is read, so
 * an exported shell variable works without any file existing.
 *
 * Otherwise, contract §12's order applies with **one asymmetry that is the whole
 * point of the override**:
 *
 * - **`$MEDIA_LAB_ENV` is authoritative when set and never falls through.** A
 *   path that does not exist is `E_NO_CREDENTIAL` naming that path — not a
 *   reason to try `~/.config/media-lab/.env`. "Use this file" is what setting it
 *   means, so a typo in it must fail loudly rather than silently resolve a
 *   *different* key.
 * - **Candidates 2 and 3 fall through when absent**, which is the ordinary
 *   layering: no home file, try the tool directory.
 *
 * §12 carried the opposite rule until 2026-08-16 — "a hit is a file that exists"
 * applied uniformly — while justifying it with "a typo'd `$MEDIA_LAB_ENV`
 * failing loudly beats silently reading a stale key from somewhere else", which
 * is the behaviour the rule prevented. It was found when two agents disagreed
 * about a measurement neither could reproduce: `MEDIA_LAB_ENV=/no/such/file`
 * fell through to a real `~/.config/media-lab/.env`, so a probe meant to remove
 * the credential proved only that the machine had one.
 *
 * Unchanged, and deliberately: an **existing** file that sets no `FAL_KEY`
 * refuses rather than falling through, on every candidate including the override
 * — otherwise "hit" would mean something different for a present-but-incomplete
 * file than for a missing one. An unreadable or malformed file refuses too.
 */
export function loadFalKey(options: LoadFalKeyOptions = {}): string {
  // Both of §12's inputs come from `options.env`, defaulting to `process.env`.
  // An in-process caller can therefore supply *or suppress* a credential
  // through the seam, exactly as §1's `$MEDIA_LAB_STUDY` already allows,
  // instead of mutating process-global state to say anything about one.
  const env = options.env ?? process.env;
  const exported = env['FAL_KEY'];
  if (exported) return exported;

  const candidates = envFileCandidates(options);
  // When set, `$MEDIA_LAB_ENV` is `envFileCandidates`' first entry — so index 0
  // is the override exactly when one exists. Compared by index rather than by
  // string, because an override that happens to name the same path as candidate
  // 2 is still the override and must not fall through.
  // An empty value is *unset* (see `envFileCandidates`): it names no file, so
  // it is not an override and the ordinary order applies unchanged.
  const overridden = env['MEDIA_LAB_ENV'] !== undefined && env['MEDIA_LAB_ENV'] !== '';

  for (const [index, candidate] of candidates.entries()) {
    const isOverride = overridden && index === 0;

    let key: string | undefined;
    try {
      key = readEnvFileKey(candidate);
    } catch {
      // Missing is the ordinary case for candidates 2 and 3 and moves on.
      // Missing is a **refusal** for the override (§12). Anything else —
      // unreadable, malformed — is a precondition failure on the same
      // credential, and gets the same named exit rather than a stack trace.
      if (!existsSync(candidate)) {
        if (!isOverride) continue;
        throw noCredential(
          `$MEDIA_LAB_ENV is set to ${candidate}, which does not exist. An explicit override names the ` +
            'file to use, so contract §12 refuses here rather than falling through to ' +
            '~/.config/media-lab/.env — a typo must not silently resolve a different key. Fix the path, ' +
            'or unset $MEDIA_LAB_ENV to use the default order',
          candidates,
        );
      }
      throw noCredential(`could not read the env file at ${candidate}`, candidates);
    }

    if (key) return key;

    throw noCredential(`${candidate} sets no FAL_KEY`, candidates);
  }

  throw noCredential('no env file exists on the resolution order', candidates);
}

/**
 * Loads one candidate with `process.loadEnvFile` and returns the `FAL_KEY` **that
 * file set**, or `undefined` when it set none. Rethrows what `loadEnvFile`
 * throws — a missing or unreadable path — for {@link loadFalKey} to classify.
 *
 * **The ambient `FAL_KEY` is removed across the load and restored after**, and
 * that is what makes `options.env` a real seam rather than a decoration.
 * `process.loadEnvFile` is Node's only `.env` reader here, it writes into
 * `process.env`, and — measured on Node 26 — it **does not override a variable
 * `process.env` already carries**. So without this, a caller that injected an
 * env *without* a credential, over a process that has one, would read the
 * ambient key back out of `process.env` and be told the file supplied it: the
 * exact wrong answer three credential probes in this phase already produced.
 *
 * The restore puts back exactly what was there, so this function never changes
 * a `FAL_KEY` the process already carried. Where nothing was carried — the
 * ordinary case, since a truthy ambient key short-circuits before any file is
 * read — the loaded value stays in `process.env`, which is the behaviour before
 * this seam existed.
 */
function readEnvFileKey(candidate: string): string | undefined {
  const had = Object.hasOwn(process.env, 'FAL_KEY');
  const ambient = process.env['FAL_KEY'];
  delete process.env['FAL_KEY'];

  let loaded: string | undefined;
  try {
    process.loadEnvFile(candidate);
    loaded = process.env['FAL_KEY'];
  } finally {
    if (had) process.env['FAL_KEY'] = ambient ?? '';
  }

  return loaded;
}

function noCredential(reason: string, candidates: string[]): MediaLabError {
  return new MediaLabError(
    'E_NO_CREDENTIAL',
    [
      `FAL_KEY is not available: ${reason}.`,
      'Export FAL_KEY, or write it into one of these paths — $MEDIA_LAB_ENV is authoritative when set,',
      'and the other two fall through when absent (contract §12):',
      ...candidates.map((candidate, index) => `  ${index + 1}. ${candidate}`),
    ].join('\n'),
  );
}
