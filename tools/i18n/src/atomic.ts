/**
 * Whole-file writes for files another process may be reading or writing at the same moment: a `check` reading the lock
 * while a sync writes it, or two scoped syncs both writing `i18n/resolved-sets.json`. Each write goes to a temporary
 * named for this process beside the file, then is renamed over it, so a reader sees the old bytes or the new, never a
 * part, and two writers never share a temporary.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** `.<name>.<pid>.<uuid>.tmp`: the writer's pid in the name, so a pruner can leave a live writer's temporary alone. */
const temporaryOf = (file: string): string => path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`);

function discard(temporary: string): void {
  try {
    unlinkSync(temporary);
  } catch {
    // Already renamed or linked away, or never written.
  }
}

/** Writes `text` to `file` by rename; false, writing nothing, when the file already holds it. */
export function replaceFile(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  const temporary = temporaryOf(file);
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, file);
  } finally {
    discard(temporary);
  }
  return true;
}

/** The pid of the process writing `file` when it is one of `replaceFile`'s temporaries, else undefined. */
export function writerOf(file: string): number | undefined {
  const pid = /^\..+\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/.exec(path.basename(file))?.[1];
  return pid === undefined ? undefined : Number(pid);
}
