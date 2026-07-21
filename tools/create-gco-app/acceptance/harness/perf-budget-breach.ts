/**
 * Shared payload generators for the `performance:page-weight` Phase-3
 * negatives — `mutateFrontendPerfBudget` (t3-frontend-checks),
 * `buildPerfBudgetBreachingPage` (t3-lefthook) and, on the island-graph axis,
 * `mutateFrontendIslandPayload` (t3-frontend-checks).
 *
 * WHY THIS EXISTS. Both negatives used to inflate a page with one identical
 * paragraph repeated 6000 times: 780,000 B / 738,000 B on disk. That breached
 * a RAW-denominated 300 KB total budget. Once the checker started gating on
 * TRANSFER size the same payloads measured 3,175 B and 2,648 B gzip-9 — a 245x
 * reduction, because a repeated string is the single most compressible input
 * there is. Both negatives passed the gate they existed to fail, silently. A
 * repeated-prose payload cannot be rescued by making it longer, and "unique
 * per-paragraph prose" is not enough either: natural language still gzips
 * 3-4x, so the raw payload would have to be many megabytes.
 *
 * WHAT REPLACES IT. Base64 of a seeded PRNG stream. Base64 carries 6 bits of
 * entropy per 8-bit character, so gzip -9 can reclaim at most ~25% of it and
 * measurably does exactly that (ratio 0.753, stable across sizes) — the
 * payload's transfer size stays within a few percent of its size on disk, which
 * is the property the old fixture lacked. It is seeded, so every run produces
 * byte-identical content and a failure is reproducible.
 *
 * HOW IT IS SIZED. Against the LIVE template budgets, not a hard-coded number:
 * the target is `BREACH_FACTOR x` a named `/*` category budget, and the
 * generator measures its own gzip -9 output and grows until it reaches that
 * target. A future re-baseline therefore re-sizes every negative instead of
 * quietly re-vacuating it, and the breach is true by construction rather than by
 * a comment asserting it.
 *
 * WHICH BUDGET EACH PAYLOAD IS SIZED AGAINST. The document payloads use `total`
 * because it is the largest — a payload over the total is over every category it
 * lands in as well, including `document`. The island payload uses `script`,
 * because that negative exists to prove island JS is gated *as javascript*, and
 * sizing it against `total` would leave which budget caught it ambiguous.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync, constants as zlibConstants } from 'node:zlib';

/** Absolute path of `tools/create-gco-app`. */
const PACKAGE_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');

/**
 * The budgets file every scaffolded frontend receives. It is copied verbatim
 * (no `.eta`), so the template and any scaffold agree by construction — reading
 * the template keeps both call sites on one source, including the lefthook
 * fixture, which is built at module scope with no scaffold in hand.
 */
const BUDGETS_FILE = path.join(
  PACKAGE_ROOT,
  'templates/components/frontend/performance-budgets.json',
);

/**
 * How far past the total budget the payload must land. `2x` is the floor the
 * negatives must hold to; `3x` leaves room for a re-baseline to tighten
 * budgets somewhat without the margin being eaten.
 */
const BREACH_FACTOR = 3;

/** Fixed seed — the payload is identical on every run, so failures reproduce. */
const PRNG_SEED = 0x5eed;

/** Characters per emitted `<p>`, so the markup is not one multi-hundred-KB line. */
const CHARS_PER_PARAGRAPH = 120;

/** Guard against a non-converging growth loop (it converges in 1-2 passes). */
const MAX_SIZING_PASSES = 8;

const KB = 1024;

interface LighthouseBudgetFile {
  readonly path: string;
  readonly resourceSizes?: readonly { resourceType: string; budget: number }[];
}

/**
 * One `/*` default budget in BYTES, read from the template budgets file.
 *
 * @param resourceType - a Lighthouse `resourceType` (`total`, `script`, …)
 */
export function defaultTransferBudgetBytes(resourceType: string): number {
  const budgets = JSON.parse(
    readFileSync(BUDGETS_FILE, 'utf-8'),
  ) as LighthouseBudgetFile[];
  const defaults = budgets.find((entry) => entry.path === '/*');
  const budget = defaults?.resourceSizes?.find(
    (size) => size.resourceType === resourceType,
  )?.budget;

  if (budget === undefined) {
    throw new Error(
      `No default ("/*") "${resourceType}" resourceSize in ${BUDGETS_FILE} — ` +
        `the performance-budget negatives cannot be sized against the real gate.`,
    );
  }
  return budget * KB;
}

/** The `/*` total budget in bytes, read from the template budgets file. */
export function totalTransferBudgetBytes(): number {
  return defaultTransferBudgetBytes('total');
}

/** gzip -9: the exact encoding the checker denominates budgets in. */
function transferSize(markup: string): number {
  return gzipSync(Buffer.from(markup, 'utf-8'), {
    level: zlibConstants.Z_BEST_COMPRESSION,
  }).length;
}

/**
 * mulberry32 — a 32-bit seeded PRNG. Deterministic, dependency-free, and its
 * output passes well enough for "gzip cannot find a pattern in this", which is
 * the only property required here.
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `byteCount` PRNG bytes as base64 — HTML-safe (`A-Za-z0-9+/=`, no `<`/`&`/`{`). */
function highEntropyBase64(byteCount: number): string {
  const random = mulberry32(PRNG_SEED);
  const bytes = Buffer.allocUnsafe(byteCount);
  for (let i = 0; i < byteCount; i += 1) {
    bytes[i] = Math.floor(random() * 256);
  }
  return bytes.toString('base64');
}

/** Split the payload into `<p>` elements so the result is well-formed markup. */
function wrapAsParagraphs(payload: string): string {
  const paragraphs: string[] = [];
  for (let i = 0; i < payload.length; i += CHARS_PER_PARAGRAPH) {
    paragraphs.push(`<p>${payload.slice(i, i + CHARS_PER_PARAGRAPH)}</p>`);
  }
  return paragraphs.join('\n') + '\n';
}

/**
 * Grow a rendered payload until its own gzip -9 output reaches `target`.
 *
 * The loop measures rather than assumes: base64's compression ratio is stable
 * today, but an encoder change that made it compress better would otherwise
 * shrink the breach without anything failing.
 *
 * @param target - required gzip -9 size of the rendered result, in bytes
 * @param render - wraps `byteCount` PRNG bytes of base64 into the final text
 */
function growToTarget(
  target: number,
  render: (payload: string) => string,
): string {
  // base64 inflates 4/3 and gzip reclaims ~3/4 of that, so bytes-in is very
  // close to transfer-bytes-out. One pass normally suffices.
  let byteCount = target;

  for (let pass = 0; pass < MAX_SIZING_PASSES; pass += 1) {
    const text = render(highEntropyBase64(byteCount));
    const measured = transferSize(text);
    if (measured >= target) return text;
    byteCount = Math.ceil((byteCount * target * 1.05) / measured);
  }

  throw new Error(
    `Could not generate a payload reaching ${target} B gzip -9 in ` +
      `${MAX_SIZING_PASSES} passes — the entropy source is compressing.`,
  );
}

let cachedMarkup: string | undefined;

/**
 * Markup whose gzip -9 size is at least `BREACH_FACTOR x` the total page-weight
 * budget. Memoized — both negatives and every repeat call share one payload.
 */
export function buildBudgetBreachingMarkup(): string {
  cachedMarkup ??= growToTarget(
    totalTransferBudgetBytes() * BREACH_FACTOR,
    wrapAsParagraphs,
  );
  return cachedMarkup;
}

/**
 * Name of the payload module the island-graph negative writes into the counter
 * module, without extension. One constant so the file the mutator WRITES and the
 * specifier of the dynamic `import()` it INJECTS cannot drift apart.
 */
export const ISLAND_PAYLOAD_MODULE = 't3-island-payload';

let cachedIslandModule: string | undefined;

/**
 * A TypeScript module whose gzip -9 source size is at least `BREACH_FACTOR x`
 * the `script` budget — the payload the island-graph negative hangs off the
 * `Counter` island's import graph.
 *
 * SIZED AGAINST `script`, NOT `total`. The point of that negative is to prove
 * island payload is gated *as javascript*, so the breach has to be big enough
 * to fail the `script` category on its own; sizing against `total` would leave
 * it ambiguous which budget caught it. `BREACH_FACTOR x` keeps the margin wide
 * enough that a future re-baseline re-sizes the fixture instead of quietly
 * re-vacuating it.
 *
 * WHY THE PAYLOAD IS A FUNCTION, NOT A BARE CONSTANT. Rollup drops an exported
 * constant nothing reads. The checksum loop reads every character, so the
 * literal survives tree-shaking and minification into the emitted chunk.
 *
 * Memoized — the growth loop runs once per process.
 */
export function buildIslandPayloadModule(): string {
  cachedIslandModule ??= growToTarget(
    defaultTransferBudgetBytes('script') * BREACH_FACTOR,
    (payload) =>
      [
        '// Phase-3 negative fixture — high-entropy island payload.',
        `export const ISLAND_PAYLOAD = ${JSON.stringify(payload)};`,
        '',
        'export function islandPayloadChecksum(seed: number): number {',
        '  let sum = seed;',
        '  for (let i = 0; i < ISLAND_PAYLOAD.length; i += 1) {',
        '    sum = (sum + ISLAND_PAYLOAD.charCodeAt(i)) % 997;',
        '  }',
        '  return sum;',
        '}',
        '',
      ].join('\n'),
  );
  return cachedIslandModule;
}
