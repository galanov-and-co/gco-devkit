/**
 * The Cloudflare Worker names a scaffolded project deploys to.
 *
 * Every frontend and Worker component deploys as `<project>-<component>`, `-staging` and
 * `-production`, so two projects in one Cloudflare account cannot claim the same Worker
 * (gco-devkit#527). Templates read the prefix as `it.workerPrefix`; a frontend's mode switch
 * appends its package name, normalized the way `sanitizeWorkerName` in
 * `templates/components/frontend/scripts/switch-frontend-mode.ts` does, which this module
 * mirrors for the length check.
 */

/** Cloudflare's limit on a Worker name. */
export const WORKER_NAME_MAX_LENGTH = 63;

const ENVIRONMENT_SUFFIXES = ['', '-staging', '-production'] as const;

/** Lowercase letters, digits and single dashes, with no dash at either end. */
export function normalizeWorkerName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The project part of every Worker name. */
export function workerPrefix(projectName: string): string {
  return normalizeWorkerName(projectName);
}

/** The names a component deploys to, or none for a type that deploys no Worker. */
export function workerNamesFor(projectName: string, component: { type: string; name: string }): string[] {
  if (component.type !== 'frontend' && component.type !== 'worker') return [];
  const base = `${workerPrefix(projectName)}-${normalizeWorkerName(component.name)}`;
  return ENVIRONMENT_SUFFIXES.map((suffix) => `${base}${suffix}`);
}

/**
 * Refuses, before anything is written, a project whose Worker names Cloudflare would reject:
 * an empty project part, or a name over 63 characters.
 */
export function assertWorkerNamesFit(
  projectName: string,
  components: readonly { type: string; name: string }[],
): void {
  const deploying = components.filter((c) => c.type === 'frontend' || c.type === 'worker');
  if (deploying.length === 0) return;
  if (workerPrefix(projectName) === '') {
    throw new Error(
      `Project name "${projectName}" leaves no letters or digits for its Cloudflare Worker names ` +
        `(<project>-<component>). Use a name with at least one letter or digit.`,
    );
  }
  for (const component of deploying) {
    const tooLong = workerNamesFor(projectName, component).filter(
      (name) => name.length > WORKER_NAME_MAX_LENGTH,
    );
    const longest = tooLong.at(-1);
    if (longest !== undefined) {
      throw new Error(
        `${component.type}/${component.name} would deploy as the Cloudflare Worker "${longest}", ` +
          `${longest.length} characters; Cloudflare allows ${WORKER_NAME_MAX_LENGTH}. ` +
          `Shorten the project or component name by ${longest.length - WORKER_NAME_MAX_LENGTH}.`,
      );
    }
  }
}
