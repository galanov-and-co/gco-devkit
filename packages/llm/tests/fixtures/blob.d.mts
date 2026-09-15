/**
 * Types for `blob.mjs`, which is plain ESM JavaScript because the stdio MCP
 * server that imports it is spawned by a vendor CLI with no build step (see
 * that file's own doc comment). This declaration is what lets
 * `tests/probes.integration.test.ts` import the same module under
 * `tsconfig.test.json`'s `strict`.
 */

/** The interior marker for a blob of `n` estimated tokens — a truncated SHA-256 of `n`, so it cannot be derived from the model's context. */
export declare function markerFor(n: number): string;

/** Numbered lines sized to roughly `n` estimated tokens, with the middle line overwritten by `markerFor(n)`. */
export declare function generateBlob(n: number): {
  text: string;
  totalLines: number;
  markerLine: number;
  markerValue: string;
};
