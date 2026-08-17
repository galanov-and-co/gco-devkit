import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import {
  CANONICAL_JSON_ERROR_CODE,
  canonicalJson,
  canonicalRejectionMessage,
  deriveSeed,
  hashReferenceBytes,
  requestKey,
  type CanonicalRejectionReason,
  type RequestKeyInput,
} from '../src/key.js';
import { resolveParams, type ArmConfig, type SubjectConfig } from '../src/config.js';
import { ExitCode, MediaLabError, isMediaLabError } from '../src/errors.js';

/**
 * Steps 2.3–2.5. Every assertion here is offline and deterministic: the whole
 * module is pure functions over bytes, which is why contract §5 can be checked
 * exhaustively without a credential or a network.
 */

/**
 * The two reference hashes `baseInput` carries, as a tuple so the reordering
 * test can name both without indexing into a `string[]`.
 */
const BASE_REFERENCE_HASHES: readonly [string, string] = ['a'.repeat(64), 'b'.repeat(64)];

/** A minimal, valid key input; each test varies exactly one field. */
function baseInput(overrides: Partial<RequestKeyInput> = {}): RequestKeyInput {
  return {
    endpoint: 'fal-ai/flux-2/flash/edit',
    prompt: 'Make the overall colours slightly warmer.',
    referenceHashes: [...BASE_REFERENCE_HASHES],
    params: { quality: 'high', num_inference_steps: 28 },
    replicate: 0,
    ...overrides,
  };
}

/**
 * A caught canonicalisation refusal: the `MediaLabError` itself plus the two
 * diagnostics its message carries, read back the way any consumer would.
 */
interface CaughtRejection {
  error: MediaLabError;
  code: string;
  exitCode: number;
  message: string;
  reason: CanonicalRejectionReason;
  valuePath: string;
}

/** The fixed message shape `canonicalRejectionMessage` writes. */
const REJECTION_MESSAGE =
  /^E_NOT_CANONICAL: (?<detail>.+) \[at: (?<path>.+)\] \[reason: (?<reason>[a-z-]+)\]$/s;

/**
 * Catches a canonicalisation rejection so its code, exit status and the two
 * diagnostics in its message can be asserted. A refusal is an ordinary
 * `MediaLabError` — that is what makes Phase 3's CLI able to catch it — so the
 * reason and the value path are read out of the message rather than off extra
 * fields.
 */
function rejectionOf(fn: () => unknown): CaughtRejection {
  try {
    fn();
  } catch (caught) {
    if (!isMediaLabError(caught)) throw caught;

    const parsed = REJECTION_MESSAGE.exec(caught.message)?.groups;
    if (parsed === undefined) {
      throw new Error(`refusal message is not in the fixed shape: ${caught.message}`);
    }

    return {
      error: caught,
      code: caught.code,
      exitCode: caught.exitCode,
      message: caught.message,
      reason: parsed['reason'] as CanonicalRejectionReason,
      valuePath: parsed['path'] as string,
    };
  }
  throw new Error('expected a MediaLabError refusal, but nothing was thrown');
}

describe('canonicalJson — key ordering', () => {
  it('sorts object keys, so declaration order does not change the output', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ a: 2, b: 1 })).toBe(canonicalJson({ b: 1, a: 2 }));
  });

  it('sorts by UTF-16 code unit, not by locale', () => {
    // Locale collation would interleave these; code-unit order puts every
    // uppercase letter, and `_`, ahead of the lowercase ones.
    const keys = ['b', 'A', 'a', 'B', '_', 'Z'];
    const value = Object.fromEntries(keys.map((k, i) => [k, i]));
    const order = [...canonicalJson(value).matchAll(/"([^"]+)":/g)].map((m) => m[1]);
    expect(order).toEqual(['A', 'B', 'Z', '_', 'a', 'b']);
  });

  it('sorts nested object keys too', () => {
    expect(canonicalJson({ outer: { z: 1, a: { y: 1, b: 2 } } })).toBe(
      '{"outer":{"a":{"b":2,"y":1},"z":1}}',
    );
  });
});

describe('canonicalJson — arrays', () => {
  it('preserves array order', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
  });

  it('gives a different serialisation for a different array order', () => {
    expect(canonicalJson({ refs: ['a', 'b'] })).not.toBe(canonicalJson({ refs: ['b', 'a'] }));
  });

  it('rejects an undefined element rather than emitting null in its place', () => {
    // `JSON.stringify` turns an array hole or an `undefined` element into
    // `null`, which would make two different requests hash identically.
    expect(rejectionOf(() => canonicalJson([1, undefined, 3])).reason).toBe('undefined');
  });
});

describe('canonicalJson — sparse arrays', () => {
  /**
   * A one-element array that is a **hole**, not an `undefined` element.
   * `Array.from({ length: 1 })` would produce a dense `[undefined]`, so the
   * constructor is the only way to build the value under test.
   */
  function oneHole(): string[] {
    // eslint-disable-next-line @typescript-eslint/no-array-constructor
    return new Array<string>(1);
  }

  it('refuses a hole with the named error, at its own index', () => {
    // eslint-disable-next-line no-sparse-arrays
    const sparse = [1, , 3];
    expect(sparse).toHaveLength(3);
    expect(Object.hasOwn(sparse, 1)).toBe(false);

    const rejection = rejectionOf(() => canonicalJson(sparse));
    expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(rejection.exitCode).toBe(ExitCode.Refused);
    expect(rejection.reason).toBe('undefined');
    expect(rejection.valuePath).toBe('$[1]');
  });

  it('never emits a hole as nothing, so its output is always parseable JSON', () => {
    // `Array#map` skips holes, so an implementation built on it left `parts`
    // sparse and `join(',')` rendered each hole as an empty string: `[1, , 3]`
    // serialised to `"[1,,3]"`, which `JSON.parse` rejects outright.
    expect(() => canonicalJson([1, , 3])).toThrow(MediaLabError); // eslint-disable-line no-sparse-arrays
    expect(JSON.parse(canonicalJson([1, 2, 3]))).toEqual([1, 2, 3]);
  });

  it('does not collapse a one-hole array onto the empty array', () => {
    // The collision this pins: both used to serialise to `"[]"`, so a subject
    // with no references and a subject whose one reference failed to be
    // assigned shared a cache entry and rendered the same image.
    expect(canonicalJson([])).toBe('[]');
    expect(rejectionOf(() => canonicalJson(oneHole())).reason).toBe('undefined');
  });

  it('refuses a reference list assembled by index that left a gap', () => {
    // Contract §2 merges a subject's references with `sharedReferences` sorted
    // by an explicit integer `order`, and `refs[order] = hash` is the natural
    // assembly. A missing `order` leaves a hole rather than a short array.
    const refs: string[] = [];
    refs[1] = 'a'.repeat(64);
    expect(refs).toHaveLength(2);
    expect(Object.hasOwn(refs, 0)).toBe(false);

    const rejection = rejectionOf(() => canonicalJson(refs));
    expect(rejection.reason).toBe('undefined');
    expect(rejection.valuePath).toBe('$[0]');
  });

  it('gives no requestKey at all to a request whose referenceHashes are sparse', () => {
    // The end of the same chain: no key, rather than the key of a different
    // request. `[]` produces a key; a one-hole list produces a refusal.
    expect(requestKey(baseInput({ referenceHashes: [] }))).toMatch(/^[0-9a-f]{64}$/);

    const rejection = rejectionOf(() => requestKey(baseInput({ referenceHashes: oneHole() })));
    expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(rejection.reason).toBe('undefined');
    expect(rejection.valuePath).toBe('$.referenceHashes[0]');
  });
});

describe('canonicalJson — nesting depth', () => {
  /**
   * A chain of `wraps` nested objects around a scalar leaf. With the top-level
   * value at depth 1, the leaf sits at depth `wraps + 1`, so `wraps = 63` puts
   * it exactly on the bound and `wraps = 64` puts it one level past.
   */
  function nestObjects(wraps: number): unknown {
    let value: unknown = 1;
    for (let i = 0; i < wraps; i += 1) value = { a: value };
    return value;
  }

  /** The same chain built from single-element arrays. */
  function nestArrays(wraps: number): unknown {
    let value: unknown = 1;
    for (let i = 0; i < wraps; i += 1) value = [value];
    return value;
  }

  it('serialises a value sitting exactly on the bound', () => {
    // 63 wraps + the leaf = depth 64, the deepest level §5's canonical form may
    // contain. Round-tripping it proves the bound admits, rather than merely
    // tolerates, the last accepted level.
    const onTheBound = nestObjects(63);
    expect(JSON.parse(canonicalJson(onTheBound))).toEqual(onTheBound);

    const arrays = nestArrays(63);
    expect(JSON.parse(canonicalJson(arrays))).toEqual(arrays);
  });

  it('refuses the next level with the named code, exit status, reason and path', () => {
    // 64 wraps puts the leaf at depth 65 — one past the bound.
    const rejection = rejectionOf(() => canonicalJson(nestObjects(64)));

    expect(rejection.error).toBeInstanceOf(MediaLabError);
    expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(rejection.exitCode).toBe(ExitCode.Refused);
    expect(rejection.reason).toBe('max-depth-exceeded');
    // The path names the value that tripped the bound: 64 `.a` steps from `$`.
    expect(rejection.valuePath).toBe(`$${'.a'.repeat(64)}`);
  });

  it('refuses an over-deep array at its index path', () => {
    const rejection = rejectionOf(() => canonicalJson(nestArrays(64)));
    expect(rejection.reason).toBe('max-depth-exceeded');
    expect(rejection.valuePath).toBe(`$${'[0]'.repeat(64)}`);
  });

  it('measures the depth from the top-level value, so a key input refuses inside params', () => {
    // The value contract §5 hashes is the five-field record, so a `params` value
    // is already at depth 3 and the path is the diagnostic that matters.
    const rejection = rejectionOf(() =>
      requestKey(baseInput({ params: { nested: nestObjects(64) } })),
    );
    expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(rejection.reason).toBe('max-depth-exceeded');
    expect(rejection.valuePath).toBe(`$.params.nested${'.a'.repeat(62)}`);
  });

  it('refuses a ~5000-level value as a MediaLabError, never a RangeError', () => {
    // The defect this bound closes. Unbounded, the walk overflowed the stack at
    // roughly 1950 levels of object nesting (measured on Node 26.5.0) and threw
    // a `RangeError` — not a `MediaLabError`, so `isMediaLabError()`, which
    // narrows by `instanceof`, could not see it and Phase 3's CLI would have
    // died with a stack trace instead of printing the code and exiting 3. That
    // is the same defect class as the bespoke error class this module removed.
    for (const deep of [nestObjects(5000), nestArrays(5000)]) {
      let caught: unknown;
      try {
        canonicalJson(deep);
      } catch (error) {
        caught = error;
      }

      expect(caught).not.toBeInstanceOf(RangeError);
      expect(caught).toBeInstanceOf(MediaLabError);
      expect(isMediaLabError(caught)).toBe(true);
      if (!isMediaLabError(caught)) return;
      expect(caught.code).toBe(CANONICAL_JSON_ERROR_CODE);
      expect(caught.exitCode).toBe(ExitCode.Refused);
    }
  });

  it('leaves realistic params far inside the bound', () => {
    // Teeth on the other side: the bound must never refuse a request a study
    // could plausibly write. §5's record puts a `params` value at depth 3, and
    // every generation parameter across the five candidate endpoints is a scalar
    // or a one-level object.
    const key = requestKey(
      baseInput({
        params: {
          quality: 'high',
          resolution: '2K',
          num_inference_steps: 28,
          guidance_scale: 3.5,
          image_size: { width: 1024, height: 1024 },
          loras: [{ path: 'in/style/lora.safetensors', scale: 0.8 }],
        },
      }),
    );
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('canonicalJson — NFC normalisation', () => {
  // Written as escapes on purpose: source files are themselves NFC-normalised
  // by most editors, so two literal spellings would silently become one string.
  /** A precomposed acute — U+00E1. */
  const composed = 'Ada Lovel\u00E1ce';
  /** The same text as base letter plus combining acute — U+0061 U+0301. */
  const decomposed = 'Ada Lovela\u0301ce';

  it('normalises string values, so NFC-equivalent prompts serialise identically', () => {
    expect(composed).not.toBe(decomposed);
    expect(canonicalJson({ prompt: decomposed })).toBe(canonicalJson({ prompt: composed }));
  });

  it('normalises object keys as well as values', () => {
    expect(canonicalJson({ [decomposed]: 1 })).toBe(canonicalJson({ [composed]: 1 }));
  });

  it('normalises strings inside arrays', () => {
    expect(canonicalJson([decomposed])).toBe(canonicalJson([composed]));
  });

  it('rejects two keys that collide only after normalisation', () => {
    // Silently dropping one of them would make the key depend on property
    // insertion order, which is exactly what sorting exists to remove.
    const value = { [composed]: 1, [decomposed]: 2 };
    expect(Object.keys(value)).toHaveLength(2);
    expect(rejectionOf(() => canonicalJson(value)).reason).toBe('duplicate-key');
  });
});

describe('canonicalJson — numbers', () => {
  it('round-trips 3.5 and 0.1 + 0.2 exactly', () => {
    expect(canonicalJson(3.5)).toBe('3.5');
    expect(JSON.parse(canonicalJson(3.5))).toBe(3.5);

    const sum = 0.1 + 0.2;
    expect(canonicalJson(sum)).toBe('0.30000000000000004');
    expect(JSON.parse(canonicalJson(sum))).toBe(sum);
  });

  it('accepts zero, which is below the magnitude floor by construction', () => {
    expect(canonicalJson(0)).toBe('0');
    expect(canonicalJson(-0)).toBe('0');
  });

  it('accepts the ends of the permitted magnitude band', () => {
    expect(canonicalJson(1e-7)).toBe('1e-7');
    expect(canonicalJson(-1e-7)).toBe('-1e-7');
    expect(canonicalJson(1e20)).toBe('100000000000000000000');
  });

  it('rejects NaN and both infinities with the named error', () => {
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const error = rejectionOf(() => canonicalJson({ n: value }));
      expect(error.code).toBe(CANONICAL_JSON_ERROR_CODE);
      expect(error.reason).toBe('non-finite');
    }
  });

  it('rejects 1e-8 and 1e21 rather than hashing an exponent form', () => {
    for (const value of [1e-8, -1e-8, 1e21, -1e21, Number.MAX_VALUE, Number.MIN_VALUE]) {
      const error = rejectionOf(() => canonicalJson({ n: value }));
      expect(error.code).toBe(CANONICAL_JSON_ERROR_CODE);
      expect(error.reason).toBe('number-out-of-range');
    }
  });
});

describe('canonicalJson — rejections carry a named error', () => {
  it('rejects undefined, at the top level and nested', () => {
    expect(rejectionOf(() => canonicalJson(undefined)).reason).toBe('undefined');
    expect(rejectionOf(() => canonicalJson({ a: undefined })).reason).toBe('undefined');
    expect(rejectionOf(() => canonicalJson({ a: { b: undefined } })).reason).toBe('undefined');
  });

  it('names the path to the offending value', () => {
    expect(rejectionOf(() => canonicalJson({ params: { steps: Number.NaN } })).valuePath).toBe(
      '$.params.steps',
    );
    expect(rejectionOf(() => canonicalJson({ refs: [1, Number.NaN] })).valuePath).toBe('$.refs[1]');
  });

  it('carries the named code, the refusal exit status and a message naming the path', () => {
    const rejection = rejectionOf(() => canonicalJson({ params: { steps: undefined } }));
    expect(rejection.error).toBeInstanceOf(MediaLabError);
    expect(rejection.error.name).toBe('MediaLabError');
    expect(rejection.code).toBe('E_NOT_CANONICAL');
    expect(rejection.exitCode).toBe(ExitCode.Refused);
    expect(rejection.message).toContain('$.params.steps');
    expect(rejection.message).toContain('reason: undefined');
  });

  it('writes the message in the fixed shape, so reason and path always surface', () => {
    // The diagnostics live in the message rather than on extra fields, so the
    // shape is the contract between `canonicalJson` and anything that reads it.
    expect(canonicalRejectionMessage('non-finite', '$.params.steps', 'non-finite number NaN')).toBe(
      'E_NOT_CANONICAL: non-finite number NaN [at: $.params.steps] [reason: non-finite]',
    );
    expect(rejectionOf(() => canonicalJson({ params: { steps: Number.NaN } })).message).toBe(
      canonicalRejectionMessage('non-finite', '$.params.steps', 'non-finite number NaN'),
    );
  });

  it('rejects types JSON.stringify would silently drop or rewrite', () => {
    // A function and a symbol vanish from an object and become `null` in an
    // array; a Date becomes a string through `toJSON`. Each would make two
    // different requests hash identically, or make a key depend on a value the
    // manifest never records.
    for (const value of [() => 1, Symbol('s'), new Date(0), new Map(), /re/]) {
      expect(rejectionOf(() => canonicalJson({ v: value })).reason).toBe('unsupported-type');
    }
    expect(rejectionOf(() => canonicalJson({ v: 1n })).reason).toBe('unsupported-type');
  });

  it('refuses an object with no constructor instead of throwing a raw TypeError', () => {
    // The message used to read `value.constructor.name`, which assumes
    // `constructor` resolves. It does not for an object whose prototype chain
    // ends at a prototype-less object — the property access threw a bare
    // `TypeError`, which `isMediaLabError` cannot narrow, so Phase 3's CLI
    // would have died with a stack trace instead of exiting 3. `rejectionOf`
    // rethrows anything that is not a `MediaLabError`, so this test fails loudly
    // if the raw throw comes back.
    const exotic: object = Object.create(Object.create(null) as object) as object;
    expect((exotic as { constructor?: unknown }).constructor).toBeUndefined();

    const rejection = rejectionOf(() => canonicalJson({ v: exotic }));
    expect(rejection.error).toBeInstanceOf(MediaLabError);
    expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(rejection.exitCode).toBe(ExitCode.Refused);
    expect(rejection.reason).toBe('unsupported-type');
    expect(rejection.valuePath).toBe('$.v');
  });

  it('still names the class where a constructor is available', () => {
    expect(rejectionOf(() => canonicalJson({ v: new Date(0) })).message).toContain('a Date instance');
  });

  it('is a MediaLabError, so isMediaLabError narrows it and the CLI exits 3', () => {
    // This is the bug the single-mechanism fix closes and the reason the test
    // exists. A bespoke error class outside the `MediaLabError` hierarchy is
    // invisible to `isMediaLabError`, so Phase 3's CLI would fall through its
    // named-exit branch and the process would die with a stack trace instead of
    // printing `E_NOT_CANONICAL` and exiting 3. Pin it.
    let caught: unknown;
    try {
      canonicalJson(undefined);
    } catch (error) {
      caught = error;
    }

    expect(isMediaLabError(caught)).toBe(true);
    expect(caught).toBeInstanceOf(MediaLabError);
    if (!isMediaLabError(caught)) return;
    expect(caught.code).toBe(CANONICAL_JSON_ERROR_CODE);
    expect(caught.exitCode).toBe(ExitCode.Refused);
  });

  it('surfaces the reason and the path for every one of §5’s conditions', () => {
    const cases: [() => unknown, CanonicalRejectionReason, string][] = [
      [(): unknown => canonicalJson({ params: { steps: undefined } }), 'undefined', '$.params.steps'],
      [
        (): unknown => canonicalJson({ params: { steps: Number.NaN } }),
        'non-finite',
        '$.params.steps',
      ],
      [(): unknown => canonicalJson({ params: { steps: 1e21 } }), 'number-out-of-range', '$.params.steps'],
      [(): unknown => canonicalJson({ params: { steps: 1n } }), 'unsupported-type', '$.params.steps'],
      [
        // Precomposed acute and base-plus-combining-acute: two property names
        // that are one name after NFC. Written as escapes so an NFC-normalising
        // editor cannot silently collapse them in the source.
        (): unknown => canonicalJson({ params: { ['Lovel\u00E1ce']: 1, ['Lovela\u0301ce']: 2 } }),
        'duplicate-key',
        '$.params.Lovel\u00E1ce',
      ],
      [
        // Not a property of a *value* like the five above, but a property of the
        // walk: the nesting bound that keeps a stack overflow from escaping as a
        // `RangeError`. It refuses through the same mechanism, so it is asserted
        // alongside them. `canonicalJson \u2014 nesting depth` owns the edges.
        (): unknown => {
          let deep: unknown = 1;
          for (let i = 0; i < 200; i += 1) deep = { a: deep };
          return canonicalJson({ params: { steps: deep } });
        },
        'max-depth-exceeded',
        `$.params.steps${'.a'.repeat(62)}`,
      ],
    ];

    for (const [run, reason, valuePath] of cases) {
      const rejection = rejectionOf(run);
      expect(rejection.code).toBe(CANONICAL_JSON_ERROR_CODE);
      expect(rejection.exitCode).toBe(ExitCode.Refused);
      expect(rejection.reason).toBe(reason);
      expect(rejection.valuePath).toBe(valuePath);
    }
  });
});

describe('hashReferenceBytes', () => {
  it('is sha256 of the bytes, in lowercase hex', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(hashReferenceBytes(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
    expect(hashReferenceBytes(bytes)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('distinguishes different bytes', () => {
    expect(hashReferenceBytes(new Uint8Array([1]))).not.toBe(
      hashReferenceBytes(new Uint8Array([2])),
    );
  });
});

describe('requestKey', () => {
  it('is sha256 of the canonical form of the five fields, in lowercase hex', () => {
    const input = baseInput();
    const expected = createHash('sha256')
      .update(
        canonicalJson({
          endpoint: input.endpoint,
          params: input.params,
          prompt: input.prompt,
          referenceHashes: input.referenceHashes,
          replicate: input.replicate,
        }),
        'utf8',
      )
      .digest('hex');

    expect(requestKey(input)).toBe(expected);
    expect(requestKey(input)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is unchanged when the input object literal is written in another order', () => {
    const a = requestKey({
      endpoint: 'e',
      prompt: 'p',
      referenceHashes: [],
      params: { z: 1, a: 2 },
      replicate: 3,
    });
    const b = requestKey({
      replicate: 3,
      params: { a: 2, z: 1 },
      referenceHashes: [],
      prompt: 'p',
      endpoint: 'e',
    });
    expect(a).toBe(b);
  });

  it('changes when referenceHashes are reordered — order is part of the key', () => {
    const [first, second] = BASE_REFERENCE_HASHES;
    expect(requestKey(baseInput({ referenceHashes: [first, second] }))).not.toBe(
      requestKey(baseInput({ referenceHashes: [second, first] })),
    );
  });

  it('changes with each of the five fields', () => {
    const base = requestKey(baseInput());
    expect(requestKey(baseInput({ endpoint: 'other/endpoint' }))).not.toBe(base);
    expect(requestKey(baseInput({ prompt: 'something else' }))).not.toBe(base);
    expect(requestKey(baseInput({ referenceHashes: ['c'.repeat(64)] }))).not.toBe(base);
    expect(requestKey(baseInput({ params: { quality: 'low' } }))).not.toBe(base);
    expect(requestKey(baseInput({ replicate: 1 }))).not.toBe(base);
  });

  it('hashes NFC-equivalent prompts identically', () => {
    expect(requestKey(baseInput({ prompt: 'Portrait of Ada Lovel\u00E1ce' }))).toBe(
      requestKey(baseInput({ prompt: 'Portrait of Ada Lovela\u0301ce' })),
    );
  });

  it('hashes exactly the five fields, so nothing else can be folded in', () => {
    // Contract §5's four exclusions are enforced structurally, and the check
    // that a seed, an upload URL, an `armId` or a `subjectId` cannot even be
    // *declared* on `RequestKeyInput` is a compile-time one in `src/key.ts`
    // (`RequestKeyInputExcludesSeedUrlAndLabels`), asserted beside the type it
    // constrains. It stays there rather than moving back here even once
    // `tests/**` is type-checked: it is a property of the type, and `src/` is
    // checked by `lint:tsc`, by `pnpm build`, and — through the `index.ts`
    // barrel and the emitted `.d.ts` — by every consumer of the package, not
    // only by this repo's gate. A runtime assertion over a literal written in
    // this file could never carry it either way.
    //
    // What a runtime test *can* carry is the other half: the key is sha256 of
    // the canonical form of those five fields and nothing more, so any sixth
    // input would break this equality.
    const input = baseInput();
    const canonical = canonicalJson({
      endpoint: input.endpoint,
      params: input.params,
      prompt: input.prompt,
      referenceHashes: input.referenceHashes,
      replicate: input.replicate,
    });

    expect(requestKey(input)).toBe(
      createHash('sha256').update(canonical, 'utf8').digest('hex'),
    );
  });

  it('rejects a non-canonical params value with the named error', () => {
    expect(rejectionOf(() => requestKey(baseInput({ params: { steps: Number.NaN } }))).code).toBe(
      CANONICAL_JSON_ERROR_CODE,
    );
  });
});

describe('requestKey — the Definition of Done cases', () => {
  it('gives the same key for two upload URLs of the same bytes', () => {
    /** What an upload leaves the runner holding: a fresh URL and the bytes. */
    interface UploadedReference {
      url: string;
      bytes: Uint8Array;
    }

    // One file, uploaded twice. Two real uploads return two different
    // persistent CDN URLs (measurements.md, step 1.16); the bytes are identical.
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
    const firstUpload: UploadedReference = {
      url: 'https://v3b.fal.media/files/b/0aa676ef/one_reference.png',
      bytes,
    };
    const secondUpload: UploadedReference = {
      url: 'https://v3b.fal.media/files/c/91ffaa20/two_reference.png',
      bytes: Uint8Array.from(bytes),
    };
    expect(firstUpload.url).not.toBe(secondUpload.url);
    expect(firstUpload.bytes).not.toBe(secondUpload.bytes);

    // The runner's own mapping from an upload to a key input: the bytes are
    // hashed, the URL is dropped. This is the whole of the exclusion.
    const keyFor = (upload: UploadedReference): string =>
      requestKey(baseInput({ referenceHashes: [hashReferenceBytes(upload.bytes)] }));

    expect(keyFor(firstUpload)).toBe(keyFor(secondUpload));

    // Teeth: the equality above is a property of *what the key hashes*, not of
    // calling one pure function twice. A derivation that let the URL in — the
    // same five fields plus the upload URL, through the same canonicalisation —
    // separates the two uploads and would never hit the cache.
    const keyIfTheUrlEntered = (upload: UploadedReference): string => {
      const input = baseInput({ referenceHashes: [hashReferenceBytes(upload.bytes)] });
      return createHash('sha256')
        .update(
          canonicalJson({
            endpoint: input.endpoint,
            params: input.params,
            prompt: input.prompt,
            referenceHashes: input.referenceHashes,
            referenceUrls: [upload.url],
            replicate: input.replicate,
          }),
          'utf8',
        )
        .digest('hex');
    };

    expect(keyIfTheUrlEntered(firstUpload)).not.toBe(keyIfTheUrlEntered(secondUpload));
    expect(keyIfTheUrlEntered(firstUpload)).not.toBe(keyFor(firstUpload));
  });

  it('gives the same key after the prompt-building code is reformatted', () => {
    const subject = { name: 'Ada', mood: 'warm' };

    // One implementation, then the same function reformatted, renamed, split
    // and re-indented. Nothing from the source text reaches the key.
    const buildPromptV1 = (s: { name: string; mood: string }): string =>
      `A portrait of ${s.name}, ${s.mood} light.`;

    function buildPromptV2(subjectRecord: { name: string; mood: string }): string {
      const who = subjectRecord.name;
      const light = subjectRecord.mood;
      // A deliberately different shape producing the identical string.
      return ['A portrait of ', who, ', ', light, ' light.'].join('');
    }

    expect(buildPromptV1(subject)).toBe(buildPromptV2(subject));
    expect(requestKey(baseInput({ prompt: buildPromptV1(subject) }))).toBe(
      requestKey(baseInput({ prompt: buildPromptV2(subject) })),
    );
  });
});

describe('the resolved params composition is what the key hashes', () => {
  // Plan Phase 2 QA: "a non-colliding `params` merge resolves subject-over-arm
  // **and is what the key hashes**". `config.unit.test.ts` owns the first half
  // and never calls `requestKey`; the join is the clause's whole point, so it
  // is asserted here, over both functions at once.
  const arm: ArmConfig = {
    id: 'flux-flash',
    endpoint: 'fal-ai/flux-2/flash/edit',
    params: { quality: 'high', num_inference_steps: 28 },
  };
  const subject: SubjectConfig = {
    id: 'ada',
    references: [],
    params: { guidance_scale: 3.5 },
  };

  /** The composed literal contract §2 says the merge must produce. */
  const composedLiteral = { quality: 'high', num_inference_steps: 28, guidance_scale: 3.5 };

  it('hashes the arm-and-subject composition, not either side alone', () => {
    const composed = resolveParams(arm, subject);
    expect(composed).toEqual(composedLiteral);

    const key = requestKey(baseInput({ params: composed }));
    expect(key).toBe(requestKey(baseInput({ params: composedLiteral })));
    expect(key).not.toBe(requestKey(baseInput({ params: arm.params ?? {} })));
    expect(key).not.toBe(requestKey(baseInput({ params: subject.params ?? {} })));
  });

  it('changes the key when the composition changes', () => {
    const otherSubject: SubjectConfig = { ...subject, params: { guidance_scale: 4.5 } };
    const noSubjectParams: SubjectConfig = { id: subject.id, references: [] };

    expect(requestKey(baseInput({ params: resolveParams(arm, subject) }))).not.toBe(
      requestKey(baseInput({ params: resolveParams(arm, otherSubject) })),
    );
    expect(requestKey(baseInput({ params: resolveParams(arm, subject) }))).not.toBe(
      requestKey(baseInput({ params: resolveParams(arm, noSubjectParams) })),
    );
  });

  it('is insensitive to the order the two sides were written in', () => {
    // The merge is shallow and non-colliding, so the composed object's property
    // order depends on which side declared each key — and `canonicalJson` sorts
    // it away. Reformatting a config must stay a cache hit.
    const reorderedArm: ArmConfig = {
      ...arm,
      params: { num_inference_steps: 28, quality: 'high' },
    };
    expect(requestKey(baseInput({ params: resolveParams(arm, subject) }))).toBe(
      requestKey(baseInput({ params: resolveParams(reorderedArm, subject) })),
    );
  });
});

describe('deriveSeed', () => {
  it('is the first four bytes of sha256 of the hex string, big-endian, high bit masked', () => {
    const key = requestKey(baseInput());
    const expected = createHash('sha256').update(key, 'utf8').digest().readUInt32BE(0) & 0x7fffffff;

    expect(deriveSeed(key)).toBe(expected);
  });

  it('hashes the 64-character hex text, not the raw digest bytes', () => {
    const key = requestKey(baseInput());
    const overRawBytes =
      createHash('sha256').update(Buffer.from(key, 'hex')).digest().readUInt32BE(0) & 0x7fffffff;

    expect(deriveSeed(key)).not.toBe(overRawBytes);
  });

  it('masks the high bit, so the vendor never folds the value into int32 range', () => {
    // Step 1.16's live call sent 2 520 724 266 and fal echoed 373 240 619 — a
    // difference of exactly 2**31 - 1. Masking prevents the fold; the vendor
    // reports it nowhere, so it cannot be detected after the fact.
    for (let replicate = 0; replicate < 512; replicate += 1) {
      const seed = deriveSeed(requestKey(baseInput({ replicate })));
      expect(Number.isInteger(seed)).toBe(true);
      expect(seed).toBeGreaterThanOrEqual(0);
      expect(seed).toBeLessThanOrEqual(0x7fffffff);
    }
  });

  it('would exceed int32 maximum without the mask, for keys that really occur', () => {
    // Proves the mask is doing work rather than being a no-op on this corpus.
    let unmaskedOverflows = 0;
    for (let replicate = 0; replicate < 512; replicate += 1) {
      const key = requestKey(baseInput({ replicate }));
      const unmasked = createHash('sha256').update(key, 'utf8').digest().readUInt32BE(0);
      if (unmasked > 0x7fffffff) {
        unmaskedOverflows += 1;
        expect(deriveSeed(key)).toBe(unmasked - 0x80000000);
      }
    }
    expect(unmaskedOverflows).toBeGreaterThan(0);
  });

  it('is deterministic and differs per replicate', () => {
    const a = deriveSeed(requestKey(baseInput({ replicate: 0 })));
    const b = deriveSeed(requestKey(baseInput({ replicate: 1 })));
    expect(deriveSeed(requestKey(baseInput({ replicate: 0 })))).toBe(a);
    expect(b).not.toBe(a);
  });

  it('rejects anything that is not a 64-character lowercase hex key', () => {
    for (const bad of ['', 'abc', 'A'.repeat(64), `${'a'.repeat(63)}g`, 'a'.repeat(65)]) {
      expect(() => deriveSeed(bad)).toThrow(/64-character lowercase hex/);
    }
  });
});

describe('the seed is absent from key derivation', () => {
  it('produces a key that is sha256 of a seed-free canonical form', () => {
    // Contract §5: the seed derives from the key, so hashing it would be an
    // infinite regress. Asserting that a literal written here mentions no seed
    // proves nothing about `requestKey`; asserting that `requestKey`'s output
    // *equals* sha256 of that seed-free string does — fold a seed in and the
    // two stop matching.
    const input = baseInput();
    const canonical = canonicalJson({
      endpoint: input.endpoint,
      params: input.params,
      prompt: input.prompt,
      referenceHashes: input.referenceHashes,
      replicate: input.replicate,
    });

    expect(canonical).not.toContain('seed');
    expect(requestKey(input)).toBe(createHash('sha256').update(canonical, 'utf8').digest('hex'));
  });

  it('is unchanged by deriving the seed, so the derivation cannot feed back', () => {
    // The regress the exclusion exists to prevent: the seed is a function of
    // the key, so the key must be a fixed point across the derivation.
    const input = baseInput();
    const before = requestKey(input);
    const seed = deriveSeed(before);

    expect(Number.isInteger(seed)).toBe(true);
    expect(requestKey(input)).toBe(before);
    // Feeding the seed back in — the regress written out — gives a different
    // key, which is why nothing downstream may put it in `params`.
    expect(requestKey(baseInput({ params: { ...input.params, seed } }))).not.toBe(before);
  });

  it('is stable when a seed is added to the surrounding request', () => {
    // Adding a `seed` to `params` would change the key — which is why the seed
    // lives on `ProviderRequest`, never in `params`. This asserts the direction
    // the runner must respect.
    const withSeed = requestKey(baseInput({ params: { ...baseInput().params, seed: 12345 } }));
    expect(withSeed).not.toBe(requestKey(baseInput()));
  });
});
