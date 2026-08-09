import path from 'node:path';

/**
 * Map a template's path to the path it is written to in a scaffolded project.
 *
 * Two rules, both name-only — content is untouched:
 *
 *  - `x.eta` → `x`. Eta templates are rendered, and the marker extension goes.
 *  - `gitignore` → `.gitignore`. **npm never packs a file named `.gitignore`** —
 *    it strips it from the tarball unconditionally, whatever `files` says. Shipping
 *    the templates under the dotless name is the only way they survive publish, so
 *    the dot is restored here. Keep the templates named `gitignore` on disk; a
 *    `.gitignore` under `templates/` would be silently dropped from the published
 *    package and every repo scaffolded from npm would have no ignore rules — no
 *    `node_modules`, and worse, a real `.dev.vars` / `.env` would be committable
 *    (`portfolio/rules/secrets.md`: runtime secrets are never committed).
 *
 * The scaffolder copies templates verbatim otherwise, so this is the single place
 * where a template's name and its emitted name may differ.
 */
export function templateDestPath(templateRelPath: string): string {
  const withoutEta = templateRelPath.endsWith('.eta')
    ? templateRelPath.slice(0, -4)
    : templateRelPath;

  const base = path.basename(withoutEta);
  if (base !== 'gitignore') return withoutEta;

  const dir = path.dirname(withoutEta);
  return dir === '.' ? '.gitignore' : path.join(dir, '.gitignore');
}
