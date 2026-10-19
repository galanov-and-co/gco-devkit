import path from 'node:path';

/**
 * Template basenames shipped without their leading dot. **npm never packs a file
 * named `.gitignore` or `.npmrc`** — it strips both from the tarball
 * unconditionally, whatever `files` says. Shipping the templates under the dotless
 * name is the only way they survive publish, so the dot is restored on copy. Keep
 * these templates dotless on disk; a dotted one under `templates/` is silently
 * dropped from the published package (`packaging.test.ts` guards both halves):
 *
 *  - `gitignore`: without it, every repo scaffolded from npm has no ignore rules —
 *    no `node_modules`, and worse, a real `.dev.vars` / `.env` is committable
 *    (`portfolio/rules/secrets.md`: runtime secrets are never committed).
 *  - `npmrc`: without it, the scaffold resolves `@galanov-and-co/*` only through the
 *    developer's own `~/.npmrc` (gco-devkit#1013).
 */
const DOTLESS_TEMPLATES = new Set(['gitignore', 'npmrc']);

/**
 * Map a template's path to the path it is written to in a scaffolded project.
 *
 * Two rules, both name-only — content is untouched:
 *
 *  - `x.eta` → `x`. Eta templates are rendered, and the marker extension goes.
 *  - `gitignore` → `.gitignore`, `npmrc` → `.npmrc` (`DOTLESS_TEMPLATES`).
 *
 * The scaffolder copies templates verbatim otherwise, so this is the single place
 * where a template's name and its emitted name may differ.
 */
export function templateDestPath(templateRelPath: string): string {
  const withoutEta = templateRelPath.endsWith('.eta')
    ? templateRelPath.slice(0, -4)
    : templateRelPath;

  const base = path.basename(withoutEta);
  if (!DOTLESS_TEMPLATES.has(base)) return withoutEta;

  const dir = path.dirname(withoutEta);
  return dir === '.' ? `.${base}` : path.join(dir, `.${base}`);
}
