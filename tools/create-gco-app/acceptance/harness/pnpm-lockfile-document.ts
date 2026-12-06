/**
 * The project lockfile document inside a `pnpm-lock.yaml`.
 *
 * From pnpm 11 the file can hold several YAML documents: a leading env
 * lockfile, whose importers carry only `configDependencies` and
 * `packageManagerDependencies` (pnpm 12 pins `pnpm` and `@pnpm/exe` there),
 * then the project lockfile. Both can carry `importers` and `packages`, so
 * neither "the first document" nor "the one with packages" is the project
 * lockfile: it is the one document holding `importers` or `packages` that is
 * not an env lockfile. A single-document file is that document.
 *
 * Same rule as nightale `scripts/pnpm-lockfile-document.mjs` and gco-runners
 * `website/web/scripts/pnpm-lockfile.ts`. It throws rather than guess.
 */

import { parse } from 'yaml';

const ENV_IMPORTER_FIELDS = new Set(['configDependencies', 'packageManagerDependencies']);

/** Where the project document sits in the file, as `[start, end)` offsets. */
export interface LockfileDocumentRange {
  start: number;
  end: number;
}

function isEnvLockfile(doc: Record<string, unknown>): boolean {
  const importers = doc['importers'];
  if (!importers || typeof importers !== 'object') return false;
  const fields = Object.values(importers as Record<string, unknown>).flatMap((importer) =>
    importer && typeof importer === 'object' ? Object.keys(importer) : [],
  );
  return fields.length > 0 && fields.every((field) => ENV_IMPORTER_FIELDS.has(field));
}

/** The offsets of the project lockfile document in `source`. */
export function projectLockfileRange(source: string): LockfileDocumentRange {
  const markers = [...source.matchAll(/^(?:---|\.\.\.)[ \t]*$/gm)];
  const bounds: LockfileDocumentRange[] = [];
  let start = 0;
  for (const marker of markers) {
    bounds.push({ start, end: marker.index });
    start = marker.index + marker[0].length;
  }
  bounds.push({ start, end: source.length });

  const project = bounds.filter(({ start: from, end: to }) => {
    const doc: unknown = parse(source.slice(from, to));
    if (!doc || typeof doc !== 'object') return false;
    const record = doc as Record<string, unknown>;
    return ('importers' in record || 'packages' in record) && !isEnvLockfile(record);
  });
  const [only] = project;
  if (project.length !== 1 || !only) {
    throw new Error(
      `expected exactly one project lockfile document (holding importers or packages, not an env ` +
        `lockfile); found ${project.length} among ${bounds.length} YAML document(s)`,
    );
  }
  return only;
}

/** The project lockfile document of `source`, parsed. */
export function parseProjectLockfile<T = Record<string, unknown>>(source: string): T {
  const { start, end } = projectLockfileRange(source);
  return parse(source.slice(start, end)) as T;
}
