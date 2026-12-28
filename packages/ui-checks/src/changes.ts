import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

/** A visual change somebody meant to make, from a file in `visual/changes/`. */
export interface Change {
  screens: string[];
  /** Only the pictures in these languages. Without it, all of them. */
  languages?: string[];
  change: string;
  why: string;
  file: string;
}

/** What a declaration can name. */
export interface Known {
  screens: string[];
  /** The languages of the pictures. */
  languages: string[];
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
  known: Known,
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
      const { screens, languages, change, why } = entry ?? {};
      if (!Array.isArray(screens) || !screens.length || !change || !why) {
        problems.push(`${file}: every entry needs a list of screens, change and why`);
        continue;
      }
      if (languages !== undefined && (!Array.isArray(languages) || !languages.length)) {
        problems.push(`${file}: languages has to be a list, such as [en]`);
        continue;
      }
      problems.push(
        ...screens
          .filter((pattern) => !known.screens.some((id) => covers(pattern, id)))
          .map((pattern) => `${file}: there is no screen ${pattern}`),
        ...(languages ?? [])
          .filter((language) => !known.languages.includes(language))
          .map(
            (language) =>
              `${file}: no picture is compared in ${language}, only in ${known.languages.join(', ')}`,
          ),
      );
      changes.push({ screens, ...(languages && { languages }), change, why, file });
    }
  }
  return { changes, problems };
}

/** `account` and `account/*` cover every state of a page, `*` every page. */
const covers = (pattern: string, id: string): boolean =>
  pattern === id || pattern === '*' || id.startsWith(`${pattern.replace(/\/\*$/, '')}/`);

/** The change declared for a screen's pictures in one language. */
export const findChange = (changes: Change[], id: string, language: string): Change | undefined =>
  changes.find(
    ({ screens, languages }) =>
      screens.some((pattern) => covers(pattern, id)) && (languages?.includes(language) ?? true),
  );
