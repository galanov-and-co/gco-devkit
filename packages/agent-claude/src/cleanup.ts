// Claude's transcript and leftovers (D16, D29): every session keeps its transcript for the run's life, so a retry or a
// wake can resume it; with no `eventLogDir`, the run's end removes the transcript and the session's folder of large
// tool results under the CLI's config dir, each an exact path built from the acknowledged id.
import { rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SESSION_ID = /^[A-Za-z0-9-]+$/;

export interface LeftoverPlace {
  /** The CLI's working directory. */
  readonly cwd: string;
  readonly sessionId: string;
  readonly home?: string;
}

/** The session id, refused unless it is a plain id, so no path built from it leaves its folder. */
export function checkedSessionId(sessionId: string): string {
  if (!SESSION_ID.test(sessionId) || /^-*$/.test(sessionId)) {
    throw new Error(`${JSON.stringify(sessionId)} is not a session id`);
  }
  return sessionId;
}

/** The CLI's config dir: the child env's `CLAUDE_CONFIG_DIR` unless unset or empty, else `~/.claude`. */
export function claudeConfigDir(
  childEnv: Readonly<Record<string, string | undefined>>,
  home?: string,
): string {
  return childEnv['CLAUDE_CONFIG_DIR'] || join(home ?? homedir(), '.claude');
}

/** `<config dir>/projects/<cwd, each non-alphanumeric as '-'>/<sessionId>`, the config dir from the child env. */
export function leftoverDir(
  childEnv: Readonly<Record<string, string | undefined>>,
  place: LeftoverPlace,
): string {
  const sessionId = checkedSessionId(place.sessionId);
  return join(
    claudeConfigDir(childEnv, place.home),
    'projects',
    place.cwd.replace(/[^A-Za-z0-9]/g, '-'),
    sessionId,
  );
}

/** `<config dir>/projects/<cwd, each non-alphanumeric as '-'>/<sessionId>.jsonl`: the session's transcript. */
export function transcriptFile(
  childEnv: Readonly<Record<string, string | undefined>>,
  place: LeftoverPlace,
): string {
  return `${leftoverDir(childEnv, place)}.jsonl`;
}

/** Removes the session's transcript and leftover folder; one that is not there is no failure. */
export function removeLeftovers(
  childEnv: Readonly<Record<string, string | undefined>>,
  place: LeftoverPlace,
): void {
  const file = transcriptFile(childEnv, place);
  rmSync(leftoverDir(childEnv, place), { recursive: true, force: true });
  rmSync(file, { force: true });
}
