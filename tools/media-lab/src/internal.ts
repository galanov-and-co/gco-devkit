/**
 * Small helpers shared by more than one module and exposed by none.
 *
 * **Internal — not re-exported by `src/index.ts`.** The barrel is the package's
 * permanent public surface (contract §2), and a study importing `RunConfig`
 * from it has no business seeing the tool's own narrowing helpers. Modules here
 * import from this file; nothing re-exports what it takes.
 */

/**
 * Is `value` a plain object — something whose string keys can be read?
 *
 * Arrays are excluded deliberately. Both callers narrow untrusted input:
 * `config.ts` over a study's hand-written module namespace (contract §2), and
 * `endpoints.ts` over a request's `params` (§8). An array passes
 * `typeof value === 'object'` and would then be read by key, silently
 * succeeding on a shape neither section admits.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
