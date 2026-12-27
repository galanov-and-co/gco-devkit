import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** A visual change somebody meant to make, from a file in `visual/changes/`. */
export interface Change {
  screens: string[];
  change: string;
  why: string;
  file: string;
}

const filesIn = (visual: string | undefined) => {
  const folder = visual && join(visual, 'changes');
  return folder && existsSync(folder)
    ? readdirSync(folder).filter((file) => /\.ya?ml$/.test(file))
    : [];
};

/**
 * The entries this branch adds, and what is wrong with them. A file that `main` has too belongs to older work and
 * doesn't count.
 */
export function readChanges(
  visual: string,
  mainVisual: string | undefined,
  ids: string[],
): { changes: Change[]; problems: string[] } {
  const old = new Set(filesIn(mainVisual));
  const changes: Change[] = [];
  const problems: string[] = [];
  for (const file of filesIn(visual).filter((name) => !old.has(name))) {
    const entries: unknown = parse(readFileSync(join(visual, 'changes', file), 'utf8'));
    if (!Array.isArray(entries)) {
      problems.push(`${file} has to be a list of entries with screens, change and why`);
      continue;
    }
    for (const entry of entries as Partial<Change>[]) {
      const { screens, change, why } = entry ?? {};
      if (!Array.isArray(screens) || !screens.length || !change || !why) {
        problems.push(`${file}: every entry needs a list of screens, change and why`);
        continue;
      }
      problems.push(
        ...screens
          .filter((pattern) => !ids.some((id) => covers(pattern, id)))
          .map((pattern) => `${file}: there is no screen ${pattern}`),
      );
      changes.push({ screens, change, why, file });
    }
  }
  return { changes, problems };
}

/** `account/*` covers every state of a page, `*` every page. */
function covers(pattern: string, id: string): boolean {
  return (
    pattern === id ||
    pattern === '*' ||
    (pattern.endsWith('/*') && id.startsWith(pattern.slice(0, -1)))
  );
}

export const findChange = (changes: Change[], id: string): Change | undefined =>
  changes.find(({ screens }) => screens.some((pattern) => covers(pattern, id)));
