/**
 * Blind mode's two draws — contract §7's token assignment and display order.
 *
 * **Internal — not re-exported by `src/index.ts`.** `sheet.ts` is the only
 * caller. It lives apart from `sheet.ts` because everything that module exports
 * reaches the package's front door through the barrel's `export *`, and these
 * are implementation, not surface. A module of its own is also what lets a test
 * drive many draws in memory: `emitSheet` costs a manifest read, an object probe
 * per item and two file writes per draw, so a distribution sampled through it
 * measures the host's filesystem as much as the shuffle.
 */

/** One blinded axis: the token map, its inverse, and the permuted display order. */
export interface BlindAxis {
  /** identity → token. */
  tokenOf: ReadonlyMap<string, string>;
  /** token → identity, for `blind-key.json`. */
  identityOf: Record<string, string>;
  /** The permuted display order, **as tokens**. */
  order: string[];
}

/**
 * Blinds one axis with **two independent draws**, and both are needed.
 *
 * 1. **Token assignment** is a fresh random permutation, so `A` is not the
 *    config's first arm. Deriving tokens from `armId` — or from config
 *    position — would be invertible by anyone holding `run.config.ts`, which is
 *    the maintainer doing the grading (phase-4-review-surface.md).
 * 2. **Display order** is a second, independent permutation, so column position
 *    is not a stable label either. Habit 1 is *shuffle* **and** hide labels;
 *    with arms in fixed columns a grader learns the position within a screen
 *    and the blinding is theatre (decisions §9).
 *
 * A single draw could be made to serve both, but only by making the emitted
 * `arms` array a sorted `["A","B","C"]` — at which point the two properties are
 * entangled and a later edit to either one silently breaks the other.
 */
export function blindAxis(ids: readonly string[], random: () => number): BlindAxis {
  const assignment = shuffle(ids, random);
  const tokenOf = new Map<string, string>();
  const identityOf: Record<string, string> = {};

  for (const [index, id] of assignment.entries()) {
    const token = tokenAt(index);
    tokenOf.set(id, token);
    identityOf[token] = id;
  }

  return { tokenOf, identityOf, order: shuffle(ids, random).map((id) => tokenOf.get(id) ?? '') };
}

/**
 * `A`, `B`, … `Z`, `AA`, `AB`, … — spreadsheet-column tokens.
 *
 * §7 says "a per-invocation random permutation of `A`, `B`, `C`…" and stops at
 * the ellipsis. A study of more than 26 arms or subjects is not a shape this
 * tool expects, but running out of letters must not produce a collision that
 * silently merges two arms into one column, so the sequence continues rather
 * than wrapping.
 */
function tokenAt(index: number): string {
  let remaining = index;
  let token = '';
  do {
    token = String.fromCharCode(65 + (remaining % 26)) + token;
    remaining = Math.floor(remaining / 26) - 1;
  } while (remaining >= 0);

  return token;
}

/**
 * A uniform Fisher–Yates shuffle over a copy.
 *
 * Fisher–Yates rather than `sort(() => random() - 0.5)`: a comparator-based
 * shuffle is not uniform on any engine's sort, and a non-uniform permutation
 * over-represents the identity — which is precisely the failure this whole
 * mechanism exists to prevent, arriving through the shuffle instead of through
 * the token assignment.
 */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    const here = out[index] as T;
    const there = out[swap] as T;
    out[index] = there;
    out[swap] = here;
  }

  return out;
}
