/**
 * The probe fixture's content generator, in one place.
 *
 * Both routes probe (b) and probe (c) measure need the *same* bytes for the
 * same `n`: the in-process/`dynamicTools` route imports this module from
 * `tests/probes.integration.test.ts`, and the stdio-MCP route imports it from
 * `tests/fixtures/blob-mcp-server.mjs`, which the vendor CLIs spawn directly
 * as `node <path>`. It used to be two hand-copied bodies, each with a comment
 * asking the other to stay byte-for-byte identical and nothing checking that
 * they did — the same class of defect as the earlier line-vs-token sizing bug.
 * One module, imported twice, cannot drift.
 *
 * Deliberately plain ESM JavaScript, not TypeScript: it has to run with no
 * build step, since the server that imports it is spawned by the vendor CLI
 * straight from `tests/fixtures/`. `blob.d.mts` beside it gives the
 * TypeScript side the types.
 */
import { createHash } from 'node:crypto';

/**
 * The marker written into the middle line, derived from `n` by hash.
 *
 * It must be *underivable from the model's context*, because probe (b)'s
 * whole intactness check is "did this exact string come back". The previous
 * form, `SENTINEL-<line>-<n>`, was composed entirely of things the prompt and
 * the tool description already hand the model — the size, the line number and
 * the word "sentinel" — so a model that never received the result could still
 * produce it, and on Codex (where every leg came back intact) nothing ruled
 * that out. A truncated SHA-256 of `n` cannot be guessed from `n`, so a
 * matching marker is evidence the bytes arrived.
 *
 * @param {number} n
 * @returns {string}
 */
export function markerFor(n) {
  return `MK-${createHash('sha256').update(`gco-blob-fixture:${n}`).digest('hex').slice(0, 24)}`;
}

/**
 * `n` is a target size in ESTIMATED TOKENS (characters ÷ 4 — the plan's own
 * estimator, decisions.md D5 of the wiki retrieval plan), not a line count.
 * Builds numbered lines (`1`, `2`, `3`, ...) until the running character
 * count reaches `n * 4`, then overwrites the line closest to the middle with
 * the marker above, so an intactness check can ask for interior content
 * rather than only the last line — necessary because Codex's own truncation
 * keeps the head and the tail and drops the middle (measurements.md §4): a
 * last-line-only check cannot tell that apart from an intact result.
 *
 * Sizing by *lines* alone (an earlier version of this fixture) put the probe
 * sizes nowhere near the probe table's intent: `blob(110000)` returned
 * 110,000 numbered lines, whose digits-plus-newlines total ≈ 659,000
 * characters ≈ 165,000 estimated tokens — over 50% more than the call asked
 * for, which would have pinned down the wrong number.
 *
 * @param {number} n
 * @returns {{ text: string, totalLines: number, markerLine: number, markerValue: string }}
 */
export function generateBlob(n) {
  const targetChars = n * 4;
  const lines = [];
  let chars = 0;
  let i = 0;
  while (chars < targetChars) {
    i += 1;
    const line = String(i);
    chars += line.length + 1; // +1 for the newline that joins it
    lines.push(line);
  }
  const markerLine = Math.floor(lines.length / 2) + 1; // 1-indexed
  const markerValue = markerFor(n);
  lines[markerLine - 1] = markerValue;
  return { text: lines.join('\n'), totalLines: lines.length, markerLine, markerValue };
}
