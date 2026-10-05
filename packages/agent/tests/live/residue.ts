// What a live run leaves on the machine, removed when each live file ends (setup.ts): the transcripts its Claude
// sessions kept under the CLI's config dir and their `session-env/<sessionId>/` folders, registered from each
// session's init message; the rollouts its Codex sessions kept, registered from each `thread/start` and
// `thread/resume` answer; and its temp dirs.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';

import {
  checkedSessionId,
  claudeConfigDir,
  leftoverDir,
} from '../../src/harnesses/claude/cleanup.js';
import { checkedRollout } from '../../src/harnesses/codex/adapter.js';

export interface KeptTranscript {
  /** The child's `CLAUDE_CONFIG_DIR`, or none for `~/.claude`. */
  readonly configDir: string | undefined;
  /** The CLI's working directory, as its init message reports it. */
  readonly cwd: string;
  readonly sessionId: string;
}

export interface KeptRollout {
  /** The rollout path the app-server's answer named. */
  readonly file: string;
  /** The process's `CODEX_HOME`. */
  readonly home: string;
  readonly threadId: string;
}

interface Residue {
  readonly transcripts: Map<string, KeptTranscript>;
  readonly rollouts: Map<string, KeptRollout>;
  readonly dirs: Set<string>;
}

// On globalThis, so the setup file and the test file share one registry whatever module instance each loaded.
const KEY = Symbol.for('@galanov-and-co/agent live residue');
const residue: Residue = ((globalThis as Record<symbol, Residue | undefined>)[KEY] ??= {
  transcripts: new Map(),
  rollouts: new Map(),
  dirs: new Set(),
});

/** Registers a session's transcript for removal; a resumed session registers the same id again. */
export function keepTranscript(transcript: KeptTranscript): void {
  residue.transcripts.set(
    `${transcript.configDir ?? ''}\n${transcript.cwd}\n${transcript.sessionId}`,
    transcript,
  );
}

/** Registers a Codex session's rollout for removal by its exact path; a resumed thread registers it again. */
export function keepRollout(rollout: KeptRollout): void {
  residue.rollouts.set(rollout.file, rollout);
}

/** A fresh temp dir, `<os.tmpdir()>/<prefix>-XXXXXX` with its real path, removed when the file ends. */
export function liveTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)));
  residue.dirs.add(dir);
  return dir;
}

/** Whether `cwd` is one of the run's temp dirs or inside one. */
const inTempDir = (cwd: string): boolean =>
  [...residue.dirs].some((dir) => cwd === dir || cwd.startsWith(`${dir}${sep}`));

/**
 * Removes every registered transcript (its `.jsonl`, its folder and its `session-env/<sessionId>/`), every
 * registered rollout (checked to be its thread's file under `<CODEX_HOME>/sessions/`), then each temp dir; returns
 * how many of each were registered. A removal that throws does not stop the others: the registry is
 * emptied, and the first error is thrown at the end.
 */
export function removeResidue(): { transcripts: number; rollouts: number; dirs: number } {
  const errors: unknown[] = [];
  const attempt = (remove: () => void): void => {
    try {
      remove();
    } catch (error) {
      errors.push(error);
    }
  };
  const counts = {
    transcripts: residue.transcripts.size,
    rollouts: residue.rollouts.size,
    dirs: residue.dirs.size,
  };
  for (const { configDir, cwd, sessionId } of residue.transcripts.values()) {
    attempt(() => {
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
  residue.transcripts.clear();
  for (const { file, home, threadId } of residue.rollouts.values())
    attempt(() => rmSync(checkedRollout(file, home, threadId), { force: true }));
  residue.rollouts.clear();
  for (const dir of residue.dirs) attempt(() => rmSync(dir, { recursive: true, force: true }));
  residue.dirs.clear();
  if (errors.length > 0) throw errors[0];
  return counts;
}
