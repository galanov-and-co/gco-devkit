import type { Mode } from './worker-names.ts';

/**
 * `visual/screens.yaml` with the status the page checks expect of the "not found" page at its own address: a server
 * answers 404 there, `astro preview` of a static site 200. An entry the project wrote itself stays as it is.
 */
export function withNotFoundStatus(screens: string, mode: Mode): string {
  return screens.replace(
    /^not-found: \{ path: \/404\/(?:, status: 404)? \}/m,
    `not-found: { path: /404/${mode === 'ssr' ? ', status: 404' : ''} }`,
  );
}
