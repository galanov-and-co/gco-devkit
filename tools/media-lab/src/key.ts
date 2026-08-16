/**
 * Canonical serialisation, `requestKey` and the seed derivation
 * (contract.md §5, steps 2.3–2.5).
 *
 * Everything here is a pure function over values and bytes. The key is the
 * tool's single identity: it is the cache predicate's subject, the object's
 * filename, the manifest's join column and the grade's foreign key — so a
 * serialisation that varies with anything but the request's content is a
 * silent, permanent cache miss or, worse, a silent collision.
 *
 * Contract §5's four exclusions are enforced **structurally** rather than by a
 * check: `RequestKeyInput` has nowhere to put a seed, an upload URL, an `armId`
 * or a `subjectId`. `E_KEY_COLLISION` is validated over the whole cross-product
 * by Phase 3's runner and is deliberately not implemented here.
 */

import { createHash } from 'node:crypto';

import { ExitCode, MediaLabError, type NamedErrorCode } from './errors.js';

/**
 * The lowest and highest magnitudes contract §5 permits. Outside this band a
 * number is rejected rather than hashed.
 *
 * **The band buys legibility, not determinism** — contract §5, amended
 * 2026-08-16. An earlier draft justified it as protection against engines
 * serialising the same double differently, and §5 has **retracted** that
 * hazard: `Number::toString` is fully specified by ECMA-262 as the shortest
 * round-tripping decimal, with the exponent thresholds fixed at 21 and −6, so
 * two conforming engines *cannot* disagree. §5 also records that the band's own
 * lower endpoint serialises in exponent form — `JSON.stringify(1e-7)` is
 * `"1e-7"`, measured on Node 26.5.0 — so the exponent-free floor is `1e-6`, one
 * decade above where the band starts, and "exponent-free" was never what the
 * bound delivered.
 *
 * The band is **kept as written** because the values it admits are the ones a
 * generation parameter plausibly carries, not because a narrower one would be
 * safer. The literals below are §5's, unchanged.
 */
const MIN_MAGNITUDE = 1e-7;
const MAX_MAGNITUDE = 1e21;

/**
 * The deepest nesting level a canonical form may contain, counting the
 * top-level value as level 1 — so `1` is level 1, the `1` in `{a: 1}` is level
 * 2, and a value at level 65 is refused with `E_NOT_CANONICAL`.
 *
 * **Why a bound exists at all.** Without one, a deeply nested value overflows
 * the stack as a `RangeError`, which is not a `MediaLabError` and so is
 * invisible to `isMediaLabError()` — it narrows by `instanceof`. Phase 3's CLI
 * would die with a stack trace instead of printing the code and exiting 3, the
 * same defect class as the bespoke error class this module already removed. An
 * explicit bound turns an unnameable crash into one of §5's ordinary refusals,
 * carrying a reason and a value path like every other one.
 *
 * **Why 64.** It has to sit comfortably below the real stack limit and
 * comfortably above anything a `params` object could plausibly carry, and 64 is
 * roughly two orders of magnitude from each end.
 *
 * - *Below the limit:* measured on Node 26.5.0 (this repo's runtime, macOS
 *   arm64, default 984 KB stack), the unbounded walk survived **1952** levels of
 *   object nesting and **6250** of array nesting before `RangeError`. Objects
 *   are the tighter of the two because their frame also carries a `Map`, an
 *   `Object.entries` array and a sorted key list. 64 leaves ~30× headroom on the
 *   tighter path, so the bound still fires first when `canonicalJson` is entered
 *   from an already-deep stack — which is the normal case under Phase 3's runner
 *   and vitest — and on a platform with a smaller default stack.
 * - *Above anything real:* the value hashed is §5's five-field record, so a
 *   `params` value sits at level 3. Every generation parameter across the five
 *   candidate endpoints is a scalar or a one-level object. 64 is ~20× the
 *   deepest shape a study could write without meaning to.
 *
 * A study that genuinely needs level 65 has a bug, not a configuration.
 */
const MAX_CANONICAL_DEPTH = 64;

/**
 * The named code a canonicalisation refusal carries.
 *
 * Contract §5 requires the refusal to be "a named error" and §1's table names
 * it: `E_NOT_CANONICAL` — "`canonicalJson` refuses a value per §5" — is one of
 * §1's **thirteen** closed exit-3 codes, added on 2026-08-16. It is contract text,
 * not an implementer's choice, and is declared in `errors.ts` with the rest.
 *
 * An earlier draft declared a bespoke `CanonicalJsonError` class here instead,
 * outside the `MediaLabError` hierarchy. That was a latent correctness bug, not
 * a style point: `isMediaLabError()` narrows by `instanceof MediaLabError`, so
 * Phase 3's CLI would not have caught it and the process would have died with a
 * stack trace rather than printing the code and exiting 3.
 */
export const CANONICAL_JSON_ERROR_CODE: NamedErrorCode = 'E_NOT_CANONICAL';

/**
 * Which condition a refused value tripped — contract §5's own four (`undefined`,
 * non-finite, out-of-range, and a hole, which surfaces as `undefined`), the two
 * §5 implies (a type JSON cannot carry, and two keys that are one after NFC),
 * and the walk's nesting bound.
 */
export type CanonicalRejectionReason =
  /** `undefined`, at any depth — `JSON.stringify` would drop it or emit `null`. */
  | 'undefined'
  /** `NaN`, `Infinity` or `-Infinity` — `JSON.stringify` would emit `null`. */
  | 'non-finite'
  /** A finite number outside `[1e-7, 1e21)`, which serialises with an exponent. */
  | 'number-out-of-range'
  /** A value JSON cannot carry losslessly: function, symbol, bigint, class instance. */
  | 'unsupported-type'
  /** Two distinct property names that are one name after NFC normalisation. */
  | 'duplicate-key'
  /**
   * A value nested deeper than {@link MAX_CANONICAL_DEPTH}. Refused before the
   * recursion can overflow the stack, so the failure is a `MediaLabError` the
   * CLI can narrow rather than a `RangeError` it cannot.
   */
  | 'max-depth-exceeded';

/**
 * The message a canonicalisation refusal carries, in one fixed shape:
 *
 * ```text
 * E_NOT_CANONICAL: <detail> [at: <valuePath>] [reason: <reason>]
 * ```
 *
 * Both trailers are bracketed and last, because a value path is a property name
 * and a property name may contain spaces — an unbracketed `at $.a b` cannot be
 * read back unambiguously.
 *
 * The two diagnostics a caller needs — **which** of §5's conditions tripped and
 * **where** the value sits — are in the message rather than on extra fields,
 * so the refusal is an ordinary `MediaLabError` and `MediaLabError`'s shape
 * stays the one every other refusal in the tool carries. The format is fixed
 * here (and asserted by the unit tests) so a reader, a log grep and Phase 3's
 * CLI all see the same two facts in the same place.
 */
export function canonicalRejectionMessage(
  reason: CanonicalRejectionReason,
  valuePath: string,
  detail: string,
): string {
  return `${CANONICAL_JSON_ERROR_CODE}: ${detail} [at: ${valuePath}] [reason: ${reason}]`;
}

/**
 * A refusal to canonicalise, as the tool's one error type. Thrown, never
 * exited: Phase 3's CLI is the single place a named code becomes a status.
 */
function canonicalRejection(
  reason: CanonicalRejectionReason,
  valuePath: string,
  detail: string,
): MediaLabError {
  return new MediaLabError(
    CANONICAL_JSON_ERROR_CODE,
    canonicalRejectionMessage(reason, valuePath, detail),
    ExitCode.Refused,
  );
}

/**
 * Whether a value is a plain object — one whose prototype is `Object.prototype`
 * or `null`. A `Date`, a `Map` or a class instance is refused rather than
 * serialised: `toJSON` and the empty-object fallback both erase state, and an
 * erased field makes two different requests hash identically.
 */
function isPlainObject(value: object): value is Record<string, unknown> {
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Names a non-plain object for the refusal message, without assuming
 * `constructor` resolves to anything.
 *
 * `value.constructor.name` is not safe here: the values that reach this branch
 * are precisely those whose prototype is neither `Object.prototype` nor `null`,
 * and an object whose prototype chain ends at a prototype-less object — e.g.
 * `Object.create(Object.create(null))` — has no `constructor` at all. Reading
 * `.name` off it threw a raw `TypeError`, which `isMediaLabError()` cannot
 * narrow, so Phase 3's CLI would have died with a stack trace instead of
 * printing `E_NOT_CANONICAL` and exiting 3 — the same defect the
 * `MediaLabError` hierarchy fix closed, reopened by one property access.
 */
function describeNonPlainObject(value: object): string {
  const constructor: unknown = (value as { constructor?: unknown }).constructor;
  if (typeof constructor === 'function' && constructor.name !== '') {
    return `a ${constructor.name} instance`;
  }
  return 'an object with a non-standard prototype chain';
}

/**
 * Serialises one number, or refuses it. Zero is admitted explicitly: its
 * magnitude is below the floor, and `-0` serialises as `0`, so there is no
 * ambiguity to guard against.
 */
function writeNumber(value: number, valuePath: string): string {
  if (!Number.isFinite(value)) {
    throw canonicalRejection('non-finite', valuePath, `non-finite number ${String(value)}`);
  }
  if (value !== 0) {
    const magnitude = Math.abs(value);
    if (magnitude < MIN_MAGNITUDE || magnitude >= MAX_MAGNITUDE) {
      throw canonicalRejection(
        'number-out-of-range',
        valuePath,
        `number ${String(value)} is outside [1e-7, 1e21) and would be serialised with an exponent`,
      );
    }
  }
  return JSON.stringify(value);
}

/**
 * Serialises one string. `JSON.stringify` owns the escaping — its output is
 * fully specified, so it is deterministic across engines — and NFC
 * normalisation happens first, so two spellings of one grapheme are one key.
 */
function writeString(value: string): string {
  return JSON.stringify(value.normalize('NFC'));
}

/**
 * Sorts NFC-normalised property names by UTF-16 code unit. `Array#sort` with no
 * comparator is exactly that order — never a locale collation, which would make
 * the key depend on the machine's locale.
 */
function sortedNormalisedKeys(value: Record<string, unknown>, valuePath: string): string[] {
  const seen = new Map<string, string>();
  for (const key of Object.keys(value)) {
    const normalised = key.normalize('NFC');
    const previous = seen.get(normalised);
    if (previous !== undefined) {
      throw canonicalRejection(
        'duplicate-key',
        `${valuePath}.${normalised}`,
        `keys ${JSON.stringify(previous)} and ${JSON.stringify(key)} are one key after NFC normalisation`,
      );
    }
    seen.set(normalised, key);
  }
  return [...seen.keys()].sort();
}

/**
 * Serialises one value at `depth`, where the top-level value is depth 1.
 *
 * The depth bound is checked **on entry**, before anything about the value is
 * inspected, so the refusal is raised one frame before the frame that would
 * have recursed — the bound is a property of the walk, not of the value's type.
 */
function writeValue(value: unknown, valuePath: string, depth: number): string {
  if (depth > MAX_CANONICAL_DEPTH) {
    throw canonicalRejection(
      'max-depth-exceeded',
      valuePath,
      `a value nested deeper than ${String(MAX_CANONICAL_DEPTH)} levels cannot be canonicalised`,
    );
  }

  if (value === null) return 'null';

  switch (typeof value) {
    case 'undefined':
      throw canonicalRejection('undefined', valuePath, 'undefined');
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return writeNumber(value, valuePath);
    case 'string':
      return writeString(value);
    case 'object':
      break;
    default:
      throw canonicalRejection(
        'unsupported-type',
        valuePath,
        `a ${typeof value} cannot be canonicalised`,
      );
  }

  if (Array.isArray(value)) {
    // Contract §5: arrays are "order-preserving **and required to be dense**".
    // Both halves are contract text, not an implementer's reading.
    //
    // Order-preserving: §5 makes `referenceHashes` order part of the key, so an
    // array is never sorted.
    //
    // Dense: §5 states "a hole in an array is rejected with the named error,
    // never serialised" and names the reason — "§2's `order`-keyed reference
    // merge makes `refs[order] = hash` the natural assembly, and that is a hole
    // factory. Walk indices, do not map." Indices are therefore walked
    // explicitly rather than with `Array#map`, which **skips holes**. Under
    // `map`, `parts` stayed sparse, `join` rendered each hole as an empty
    // string, and `[]` and `Array(1)` serialised identically — a real key
    // collision, which is the exact failure class this function exists to
    // remove — while `[1, , 3]` produced `"[1,,3]"`, which is not JSON at all.
    // Reading `value[index]` surfaces a hole as `undefined`, which `writeValue`
    // refuses with `reason: 'undefined'` like any other missing value.
    const elements: readonly unknown[] = value;
    const parts: string[] = [];
    for (let index = 0; index < elements.length; index += 1) {
      parts.push(writeValue(elements[index], `${valuePath}[${String(index)}]`, depth + 1));
    }
    return `[${parts.join(',')}]`;
  }

  if (!isPlainObject(value)) {
    throw canonicalRejection(
      'unsupported-type',
      valuePath,
      `${describeNonPlainObject(value)} cannot be canonicalised`,
    );
  }

  const keys = sortedNormalisedKeys(value, valuePath);
  const normalisedEntries = new Map(
    Object.entries(value).map(([key, entry]) => [key.normalize('NFC'), entry] as const),
  );
  const parts = keys.map((key) => {
    const child = normalisedEntries.get(key);
    return `${writeString(key)}:${writeValue(child, `${valuePath}.${key}`, depth + 1)}`;
  });
  return `{${parts.join(',')}}`;
}

/**
 * The canonical JSON form of a value, per contract §5: object keys sorted by
 * UTF-16 code unit, arrays order-preserving **and dense**, strings
 * NFC-normalised, and `undefined`, non-finite and out-of-range numbers rejected
 * with a named error.
 *
 * Nesting is bounded at {@link MAX_CANONICAL_DEPTH} so the walk refuses with
 * that same named error rather than overflowing the stack with a `RangeError`
 * no `isMediaLabError()` check can narrow.
 *
 * Compact — no whitespace — because whitespace is not content and a formatter
 * must never move a key.
 */
export function canonicalJson(value: unknown): string {
  return writeValue(value, '$', 1);
}

/** sha256 of one reference file's **bytes**, in lowercase hex (contract §5). */
export function hashReferenceBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Everything that enters `requestKey`, and nothing else.
 *
 * The absences are the point. There is no `seed` (it derives from the key), no
 * upload URL (fresh per upload, so the cache could never hit), no `armId` or
 * `subjectId` (labels, not inputs) and nothing derived from source text
 * (reformatting must be a cache hit).
 */
export interface RequestKeyInput {
  /** The fal endpoint id, e.g. `fal-ai/flux-2/flash/edit`. */
  endpoint: string;
  /** The prompt exactly as it will be sent. */
  prompt: string;
  /** `sha256(bytes)` in hex per reference, **ordered as sent**. */
  referenceHashes: string[];
  /** The resolved `{...arm.params, ...subject.params}` composition. */
  params: Record<string, unknown>;
  /** The replicate index, from 0. */
  replicate: number;
}

/**
 * The field names contract §5's exclusion table forbids on `RequestKeyInput`:
 * the derived `seed`, the per-upload URL in either of its spellings, and the two
 * labels.
 */
type ExcludedFromRequestKey = 'seed' | 'url' | 'referenceUrls' | 'armId' | 'subjectId';

/** Resolves only when its argument is `true`; anything else is a compile error. */
type Assert<T extends true> = T;

/**
 * Contract §5's four exclusions, as a **compile-time** assertion `lint:tsc`
 * covers. Adding any excluded field to `RequestKeyInput` makes `Assert` receive
 * `false` and fails `tsc --noEmit`.
 *
 * **It stays in `src/`, deliberately, and there is exactly one copy.** The
 * original reason was that `tsconfig.json`'s `include` is `src/**` and vitest
 * does not type-check, so `tests/` was type-checked nowhere — an assertion
 * written there had no teeth at all. A package-scoped `tsconfig.test.json`
 * covering `tests/**` closes that gap and would give the test placement teeth
 * too. This one still belongs here:
 *
 * - It is a property of the **type**, asserted beside the declaration it
 *   constrains. Someone adding a `seed` field to `RequestKeyInput` reads the
 *   refusal twenty lines below their edit rather than in another file.
 * - `src/` is type-checked by `lint:tsc` **and** by `pnpm build`, both in
 *   `quality:local`, and the alias is re-exported through `src/index.ts`, so it
 *   is carried into `dist/*.d.ts` and re-checked by every consumer that compiles
 *   against the package. A test-file assertion is checked only by this repo's
 *   own gate.
 * - It is enforced today, with no dependency on a sibling file that does not yet
 *   exist. Moving it would leave the property unenforced in the interval.
 *
 * Not duplicated into `tests/`: two copies of one tautology drift, and the
 * second copy would fail in the same commit as the first, buying nothing.
 *
 * It is exported because an unused local type is itself a `noUnusedLocals`
 * error; the alias carries no runtime weight.
 */
export type RequestKeyInputExcludesSeedUrlAndLabels = Assert<
  [Extract<keyof RequestKeyInput, ExcludedFromRequestKey>] extends [never] ? true : false
>;

/**
 * `sha256(canonicalJson({ endpoint, prompt, referenceHashes, params, replicate }))`,
 * lowercase hex (contract §5).
 *
 * The literal order below is immaterial — `canonicalJson` sorts — and it is
 * written alphabetically so the code and the emitted form read the same way.
 */
export function requestKey(input: RequestKeyInput): string {
  const canonical = canonicalJson({
    endpoint: input.endpoint,
    params: input.params,
    prompt: input.prompt,
    referenceHashes: input.referenceHashes,
    replicate: input.replicate,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** A `requestKey` as produced above: 64 lowercase hex characters. */
const REQUEST_KEY_PATTERN = /^[0-9a-f]{64}$/;

/**
 * The seed for a cell, derived from its `requestKey` (contract §5): the first
 * four bytes of `sha256(<the 64-character lowercase hex key, as UTF-8 text>)`,
 * big-endian, as a uint32, **with the high bit masked off**.
 *
 * Two details are load-bearing and both were paid for.
 *
 * The **hex text** is hashed, not the raw digest bytes — the contract fixes
 * which, and the two produce entirely different seeds.
 *
 * The **mask** is not tidiness. Step 1.16's live call sent `seed: 2520724266`
 * and fal echoed `373240619`, a difference of exactly `2**31 - 1`: the vendor
 * silently folds an unmasked uint32 into signed-32-bit range. Roughly half of
 * all keys exceed `int32` maximum, so an unmasked derivation would run half of
 * all replicates under a seed the tool neither chose nor recorded. The fold is
 * reported nowhere, so masking prevents it rather than detecting it.
 *
 * `replicate` is already inside `requestKey`, so it is not a second input.
 */
export function deriveSeed(key: string): number {
  if (!REQUEST_KEY_PATTERN.test(key)) {
    throw new TypeError(
      `deriveSeed expects a 64-character lowercase hex requestKey, received ${JSON.stringify(key)}`,
    );
  }
  return createHash('sha256').update(key, 'utf8').digest().readUInt32BE(0) & 0x7fffffff;
}
