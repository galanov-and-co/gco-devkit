// What a live run leaves on the machine, removed when each live file ends (setup.ts): its temp dirs, and whatever a
// harness package's live helpers registered here, each with the removal that package knows how to make (the
// transcripts its Claude sessions kept, the rollouts its Codex sessions kept).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

/** What a vendor's sessions keep: Claude's transcripts, Codex's rollouts. */
export type ResidueKind = 'transcripts' | 'rollouts';

interface Residue {
  readonly kept: Record<ResidueKind, Map<string, () => void>>;
  readonly dirs: Set<string>;
}

// On globalThis, so the setup file and the test file share one registry whatever module instance each loaded.
const KEY = Symbol.for('@galanov-and-co/agent live residue');
const residue: Residue = ((globalThis as Record<symbol, Residue | undefined>)[KEY] ??= {
  kept: { transcripts: new Map(), rollouts: new Map() },
  dirs: new Set(),
});

/** Registers `remove` for the teardown, under `key`: registering a key again replaces its removal. */
export function keepResidue(kind: ResidueKind, key: string, remove: () => void): void {
  residue.kept[kind].set(key, remove);
}

/** A fresh temp dir, `<os.tmpdir()>/<prefix>-XXXXXX` with its real path, removed when the file ends. */
export function liveTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `${prefix}-`)));
  residue.dirs.add(dir);
  return dir;
}

/** Whether `cwd` is one of the run's temp dirs or inside one. */
export const inTempDir = (cwd: string): boolean =>
  [...residue.dirs].some((dir) => cwd === dir || cwd.startsWith(`${dir}${sep}`));

/**
 * Makes every registered removal, the transcripts' then the rollouts', then removes each temp dir; returns how many
 * of each were registered. A removal that throws does not stop the others: the registry is emptied, and the first
 * error is thrown at the end.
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
    transcripts: residue.kept.transcripts.size,
    rollouts: residue.kept.rollouts.size,
    dirs: residue.dirs.size,
  };
  for (const kind of ['transcripts', 'rollouts'] as const) {
    for (const remove of residue.kept[kind].values()) attempt(remove);
    residue.kept[kind].clear();
  }
  for (const dir of residue.dirs) attempt(() => rmSync(dir, { recursive: true, force: true }));
  residue.dirs.clear();
  if (errors.length > 0) throw errors[0];
  return counts;
}
