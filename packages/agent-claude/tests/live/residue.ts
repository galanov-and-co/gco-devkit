// What a live run's Claude sessions leave on the machine: the transcripts they kept under the CLI's config dir and
// their `session-env/<sessionId>/` folders, registered from each session's init message and removed when the live
// file ends, by the core's teardown (../../../agent/tests/live/residue.ts).
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { inTempDir, keepResidue } from '../../../agent/tests/live/residue.js';
import { checkedSessionId, claudeConfigDir, leftoverDir } from '../../src/cleanup.js';

export interface KeptTranscript {
  /** The child's `CLAUDE_CONFIG_DIR`, or none for `~/.claude`. */
  readonly configDir: string | undefined;
  /** The CLI's working directory, as its init message reports it. */
  readonly cwd: string;
  readonly sessionId: string;
}

/**
 * Registers a session's transcript for removal (its `.jsonl`, its folder and its `session-env/<sessionId>/`); a
 * resumed session registers the same id again.
 */
export function keepTranscript({ configDir, cwd, sessionId }: KeptTranscript): void {
  keepResidue('transcripts', `${configDir ?? ''}\n${cwd}\n${sessionId}`, () => {
    const childEnv = configDir === undefined ? {} : { CLAUDE_CONFIG_DIR: configDir };
    const folder = leftoverDir(childEnv, { cwd, sessionId });
    rmSync(`${folder}.jsonl`, { force: true });
    rmSync(folder, { recursive: true, force: true });
    rmSync(join(claudeConfigDir(childEnv), 'session-env', checkedSessionId(sessionId)), {
      recursive: true,
      force: true,
    });
    // A temp cwd's project folder is the run's alone (with the CLI's `memory/`); the package's keeps other
    // sessions'.
    if (inTempDir(cwd)) rmSync(dirname(folder), { recursive: true, force: true });
  });
}
