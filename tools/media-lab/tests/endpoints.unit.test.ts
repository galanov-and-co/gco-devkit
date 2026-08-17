import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { isMediaLabError } from '../src/errors.js';
import {
  ENDPOINT_DESCRIPTORS,
  assertReferenceCap,
  findDescriptor,
  missingPricingParams,
  requireDescriptor,
  resolveReferenceCap,
  resolveReferences,
  validateReferenceCaps,
} from '../src/endpoints.js';
import type { EndpointDescriptor, ProviderRequest } from '../src/types.js';

/**
 * The five ids contract §8 fixes, in the contract's own order. The table is
 * hand-maintained, so the test states the expectation independently rather than
 * reading it back out of the module under test.
 */
const CONTRACT_IDS = [
  'openai/gpt-image-2/edit',
  'bytedance/seedream/v5/pro/edit',
  'fal-ai/flux-2/flash/edit',
  'fal-ai/flux-2-max/edit',
  'fal-ai/nano-banana-pro/edit',
] as const;

function descriptor(id: string): EndpointDescriptor {
  return requireDescriptor(id);
}

interface RequestOverrides {
  params?: Record<string, unknown>;
  referenceUrls?: string[];
}

function request(id: string, overrides: RequestOverrides = {}): ProviderRequest {
  return {
    descriptor: descriptor(id),
    prompt: 'a worked example',
    referenceUrls: overrides.referenceUrls ?? [],
    params: overrides.params ?? {},
    seed: null,
  };
}

/** A minimal reference: `order` is the only field the sequencing rule reads. */
interface Ref {
  id: string;
  order: number;
}

function ref(id: string, order: number): Ref {
  return { id, order };
}

function refs(count: number): Ref[] {
  return Array.from({ length: count }, (_, index) => ref(`r${String(index)}`, index));
}

function caught(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (error) {
    if (!isMediaLabError(error)) throw error;
    return { code: error.code, message: error.message };
  }
  throw new Error('expected the call to throw a MediaLabError');
}

describe('the descriptor table (contract §8, step 1.3)', () => {
  it('carries exactly the five candidates, in the contract’s order', () => {
    expect(ENDPOINT_DESCRIPTORS.map((d) => d.id)).toEqual([...CONTRACT_IDS]);
  });

  it('reproduces contract §8’s candidate table row for row', () => {
    const row = (d: EndpointDescriptor) => ({
      cap: d.referenceCap,
      truncation: d.truncation,
      seed: d.supportsSeed,
      ext: d.outputExt,
      format: d.outputFormat,
      countParam: d.outputCountParam,
      // Contract §8 declares `referenceParam` a descriptor field and states it
      // is `image_urls` on all five. Asserted **per row**, so a sixth candidate
      // naming it differently shows up as a table row rather than as a silently
      // wrong constant inside `fal.ts`.
      referenceParam: d.referenceParam,
      modality: d.modality,
    });

    expect(row(descriptor('openai/gpt-image-2/edit'))).toEqual({
      cap: 16,
      truncation: 'reject',
      seed: false,
      ext: 'png',
      format: 'png',
      countParam: 'num_images',
      referenceParam: 'image_urls',
      modality: 'image',
    });
    expect(row(descriptor('bytedance/seedream/v5/pro/edit'))).toEqual({
      cap: 10,
      truncation: 'keeps-last',
      seed: false,
      ext: 'jpg',
      format: 'jpeg',
      countParam: 'num_images',
      referenceParam: 'image_urls',
      modality: 'image',
    });
    expect(row(descriptor('fal-ai/flux-2/flash/edit'))).toEqual({
      cap: 4,
      truncation: 'keeps-first',
      seed: true,
      ext: 'png',
      format: 'png',
      countParam: 'num_images',
      referenceParam: 'image_urls',
      modality: 'image',
    });
    expect(row(descriptor('fal-ai/flux-2-max/edit'))).toEqual({
      cap: 'unknown',
      truncation: 'unknown',
      seed: true,
      ext: 'jpg',
      format: 'jpeg',
      countParam: null,
      referenceParam: 'image_urls',
      modality: 'image',
    });
    expect(row(descriptor('fal-ai/nano-banana-pro/edit'))).toEqual({
      cap: 'unknown',
      truncation: 'unknown',
      seed: true,
      ext: 'png',
      format: 'png',
      countParam: 'num_images',
      referenceParam: 'image_urls',
      modality: 'image',
    });
  });

  it('exposes `num_images` on four endpoints and `null` on flux-2-max alone', () => {
    const withoutCountParam = ENDPOINT_DESCRIPTORS.filter((d) => d.outputCountParam === null);
    expect(withoutCountParam.map((d) => d.id)).toEqual(['fal-ai/flux-2-max/edit']);
    for (const d of ENDPOINT_DESCRIPTORS) {
      if (d.id !== 'fal-ai/flux-2-max/edit') expect(d.outputCountParam).toBe('num_images');
    }
  });

  it('carries `source`, a vendor `sourceUrl` and `verifiedOn` on every descriptor (DoD)', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      expect(d.source.length).toBeGreaterThan(0);
      expect(d.sourceUrl).toMatch(/^https:\/\//);
      // `verifiedOn` is per row, so the assertion is on **shape and bound**, not
      // on one shared literal: re-verifying a single endpoint must move that
      // row's date and leave the other four alone, which a literal forbids.
      expect(d.verifiedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      // A date in the future is a typo or a copied-forward value, never a
      // verification that happened. The one-day tolerance is the timezone
      // spread between whoever wrote the row and wherever the suite runs — a
      // maintainer records their local date, and a UTC runner can still be on
      // the previous one. A mistyped or copied-forward date misses by months.
      expect(Date.parse(`${d.verifiedOn}T00:00:00Z`)).toBeLessThanOrEqual(
        Date.now() + 24 * 60 * 60 * 1000,
      );
      // Bounded from below too: a date the table was never verified on — a
      // stale value carried over from an earlier draft — passes an
      // upper-bound-only check forever.
      expect(Date.parse(`${d.verifiedOn}T00:00:00Z`)).toBeGreaterThanOrEqual(
        Date.parse('2026-08-15T00:00:00Z'),
      );
      // A wiki anchor is the failure the DoD line exists to catch: Phase 7
      // rewrites `harness.md`, and a citation into a rewritten anchor fails
      // silently.
      expect(d.sourceUrl).not.toMatch(/harness\.md|gco-wiki|planning\//);
      expect(d.sourceUrl).toMatch(/fal\.ai/);
    }
  });

  it('pairs `outputExt` with the endpoint’s documented default `output_format`', () => {
    // The documented default per contract §8's table. `outputFormat` is the
    // vendor enum value; `outputExt` is the filename extension and the §5
    // magic-byte key. They differ for JPEG.
    const documented: Record<string, 'png' | 'jpeg'> = {
      'openai/gpt-image-2/edit': 'png',
      'bytedance/seedream/v5/pro/edit': 'jpeg',
      'fal-ai/flux-2/flash/edit': 'png',
      'fal-ai/flux-2-max/edit': 'jpeg',
      'fal-ai/nano-banana-pro/edit': 'png',
    };
    for (const d of ENDPOINT_DESCRIPTORS) {
      expect(['png', 'jpg']).toContain(d.outputExt);
      expect(['png', 'jpeg']).toContain(d.outputFormat);
      expect(d.outputFormat).toBe(documented[d.id]);
      expect(d.outputExt).toBe(d.outputFormat === 'jpeg' ? 'jpg' : 'png');
    }
  });

  it('never declares the reserved `webp` container (contract §5)', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      expect(d.outputExt as string).not.toBe('webp');
      expect(d.outputFormat as string).not.toBe('webp');
    }
  });

  it('carries a `capNote` on exactly the two `unknown` caps, and on no other', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      if (d.referenceCap === 'unknown') expect(d.capNote ?? '').not.toBe('');
      else expect(d.capNote).toBeUndefined();
    }
  });

  it('pairs every `capNote` with a machine-checkable vendor `capSourceUrl`', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      if (d.capNote === undefined) {
        expect(d.capSourceUrl).toBeUndefined();
        continue;
      }
      // The cap is the most contested field in the table, and for both
      // `'unknown'` rows the decisive fact is the *vendor's* — BFL's and
      // Google's — while `sourceUrl` cites fal's OpenAPI. Without this field the
      // deciding citation lives only inside `capNote`'s prose, which is the one
      // place nothing can check it.
      expect(d.capSourceUrl ?? '').toMatch(/^https:\/\//);
      expect(d.capSourceUrl ?? '').not.toMatch(/fal\.ai/);
      expect(d.capSourceUrl ?? '').not.toMatch(/harness\.md|gco-wiki|planning\//);
      // And the note must actually be reasoning from that page.
      expect(d.capNote).toContain(new URL(d.capSourceUrl ?? '').hostname);
    }
  });

  it('cites BFL for flux-2-max and Google for nano-banana-pro', () => {
    expect(descriptor('fal-ai/flux-2-max/edit').capSourceUrl).toBe(
      'https://docs.bfl.ai/flux_2/flux2_image_editing',
    );
    expect(descriptor('fal-ai/nano-banana-pro/edit').capSourceUrl).toBe(
      'https://ai.google.dev/gemini-api/docs/image-generation',
    );
  });

  it('records BFL’s published 8 on flux-2-max, and why it does not transfer', () => {
    const note = descriptor('fal-ai/flux-2-max/edit').capNote ?? '';
    expect(note).toMatch(/8/);
    expect(note).toMatch(/input_image_8/);
    expect(note).toMatch(/image_urls/);
    expect(note).toMatch(/docs\.bfl\.ai/);
    expect(note.toLowerCase()).toMatch(/unbounded/);
    expect(note.toLowerCase()).toMatch(/no documented mapping|documents no mapping/);
  });

  it('records the step-1.3a finding on nano-banana-pro', () => {
    const note = descriptor('fal-ai/nano-banana-pro/edit').capNote ?? '';
    expect(note).toMatch(/14/);
    expect(note.toLowerCase()).toMatch(/family-level/);
    expect(note).toMatch(/Gemini 3\.1 Flash Lite/);
    expect(note).toMatch(/6 object/);
    expect(note).toMatch(/5 character/);
    expect(note.toLowerCase()).toMatch(/unpublished/);
    expect(note.toLowerCase()).toMatch(/uncategorised/);
    expect(note.toLowerCase()).toMatch(/not api-enforced|nothing is api-enforced/);
    expect(note).toMatch(/ai\.google\.dev/);
  });
});

describe('descriptor lookup', () => {
  it('finds a known id and returns undefined for an unknown one', () => {
    expect(findDescriptor('fal-ai/flux-2-max/edit')?.referenceCap).toBe('unknown');
    expect(findDescriptor('fal-ai/nope')).toBeUndefined();
  });

  it('refuses an unknown id with E_ENDPOINT_UNKNOWN, naming it', () => {
    const failure = caught(() => requireDescriptor('fal-ai/nope'));
    expect(failure.code).toBe('E_ENDPOINT_UNKNOWN');
    expect(failure.message).toContain('fal-ai/nope');
  });
});

describe('price() — one worked example per descriptor, arithmetic shown', () => {
  it('gpt-image-2: 1024² at the default quality `high` → $0.219', () => {
    // Contract §8: per-image table keyed by resolution × quality; 1024² high is
    // $0.219, and `quality` defaults to `high`. One output is pinned, so:
    //   0.219 × 1 image = 0.219
    const price = descriptor('openai/gpt-image-2/edit').price(
      request('openai/gpt-image-2/edit', { params: { image_size: '1024x1024' } }),
      null,
    );
    expect(price).toBeCloseTo(0.219, 10);
  });

  it('gpt-image-2: 1024² at `low` and `medium` read the same table', () => {
    const d = descriptor('openai/gpt-image-2/edit');
    // 1024² low  = 0.015 × 1 image
    expect(
      d.price(request(d.id, { params: { image_size: '1024x1024', quality: 'low' } }), null),
    ).toBeCloseTo(0.015, 10);
    // 1024² medium = 0.061 × 1 image
    expect(
      d.price(request(d.id, { params: { image_size: '1024x1024', quality: 'medium' } }), null),
    ).toBeCloseTo(0.061, 10);
  });

  it('gpt-image-2: an unpriced resolution yields null rather than a guess', () => {
    const d = descriptor('openai/gpt-image-2/edit');
    // Only the 1024² row is published in the verified source; and no default
    // resolution is documented, so an absent `image_size` is not computable.
    expect(d.price(request(d.id, { params: { image_size: '2048x2048' } }), null)).toBeNull();
    expect(d.price(request(d.id, {}), null)).toBeNull();
  });

  it('seedream v5 pro: 1024² output with 3 references → $0.0765', () => {
    // Contract §8 / measurements: $0.0675 per output ≤1536², first input free,
    // +$0.0045 per additional input. Three references = two extras:
    //   0.0675 + (3 − 1) × 0.0045 = 0.0675 + 0.0090 = 0.0765
    const d = descriptor('bytedance/seedream/v5/pro/edit');
    const price = d.price(
      request(d.id, {
        params: { image_size: '1024x1024' },
        referenceUrls: ['a', 'b', 'c'],
      }),
      null,
    );
    expect(price).toBeCloseTo(0.0765, 10);
  });

  it('seedream v5 pro: a 2048² output crosses into the $0.135 band', () => {
    // 2048² is above 1536² and within 2048², so the output band is $0.135;
    // one reference is the free first input:
    //   0.135 + (1 − 1) × 0.0045 = 0.135
    const d = descriptor('bytedance/seedream/v5/pro/edit');
    const price = d.price(
      request(d.id, { params: { image_size: '2048x2048' }, referenceUrls: ['a'] }),
      null,
    );
    expect(price).toBeCloseTo(0.135, 10);
  });

  it('flux-2 flash: billed megapixels price directly at $0.005/MP', () => {
    // Contract §8: $0.005 per MP of input and output. The header reports the
    // processed megapixels, so:
    //   0.005 × 6 MP = 0.030
    const d = descriptor('fal-ai/flux-2/flash/edit');
    expect(d.price(request(d.id), 6)).toBeCloseTo(0.03, 10);
  });

  it('flux-2 flash: without the header, inputs count at 1 MP each plus the output', () => {
    // Inputs are resized to 1 MP, so 3 references = 3 MP. A 1024×1024 output is
    // 1048576 / 1e6 = 1.048576 MP.
    //   (3 + 1.048576) MP × $0.005 = 4.048576 × 0.005 = 0.02024288
    const d = descriptor('fal-ai/flux-2/flash/edit');
    const price = d.price(
      request(d.id, {
        params: { image_size: '1024x1024' },
        referenceUrls: ['a', 'b', 'c'],
      }),
      null,
    );
    expect(price).toBeCloseTo(0.02024288, 10);
  });

  it('flux-2 max: first processed MP $0.07, each extra $0.03', () => {
    // Contract §8: first MP $0.07, each additional $0.03; inputs count.
    //   0.07 + (5 − 1) × 0.03 = 0.07 + 0.12 = 0.19
    const d = descriptor('fal-ai/flux-2-max/edit');
    expect(d.price(request(d.id), 5)).toBeCloseTo(0.19, 10);
  });

  it('flux-2 max: no header means no computable cost — null, not zero', () => {
    // fal does not document input resizing for this endpoint, so reference
    // megapixels cannot be derived from the request alone.
    const d = descriptor('fal-ai/flux-2-max/edit');
    expect(d.price(request(d.id, { referenceUrls: ['a'] }), null)).toBeNull();
  });

  it('nano-banana-pro: $0.15 per image at the default 1K, doubled at 4K', () => {
    const d = descriptor('fal-ai/nano-banana-pro/edit');
    // Default resolution is 1K: 0.15 × 1 image = 0.15
    expect(d.price(request(d.id), null)).toBeCloseTo(0.15, 10);
    expect(d.price(request(d.id, { params: { resolution: '2K' } }), null)).toBeCloseTo(0.15, 10);
    // 4K doubles the per-image price: 0.15 × 2 = 0.30
    expect(d.price(request(d.id, { params: { resolution: '4K' } }), null)).toBeCloseTo(0.3, 10);
  });

  it('nano-banana-pro: an out-of-enum resolution yields null', () => {
    const d = descriptor('fal-ai/nano-banana-pro/edit');
    expect(d.price(request(d.id, { params: { resolution: '8K' } }), null)).toBeNull();
  });

  it('every descriptor exposes a price() that returns a number or null', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      const value = d.price(request(d.id, { params: { image_size: '1024x1024' } }), 1);
      expect(value === null || typeof value === 'number').toBe(true);
      if (value !== null) expect(Number.isFinite(value)).toBe(true);
    }
  });
});

/**
 * Contract §8, amended 2026-08-16: "`price()` must accept every documented
 * spelling of a pricing param, not only the canonical one. fal documents named
 * presets (`square_hd` and friends) alongside `"WxH"` and `{width, height}`; an
 * implementation parsing only the latter two prices `null` for a config written
 * straight from the vendor's own page, which reads as a broken cost model
 * rather than an unparsed spelling."
 *
 * The regression this pins was measured, not imagined: `seedream` with
 * `{ image_size: 'square_hd' }` — fal's own default spelling — priced `null`,
 * while `'1024x1024'` priced $0.0675.
 */
describe('price() accepts every documented spelling of `image_size` (contract §8)', () => {
  const SEEDREAM = 'bytedance/seedream/v5/pro/edit';

  it('prices fal’s named preset `square_hd` exactly as it prices "1024x1024"', () => {
    const d = descriptor(SEEDREAM);

    const preset = d.price(request(d.id, { params: { image_size: 'square_hd' } }), null);
    const canonical = d.price(request(d.id, { params: { image_size: '1024x1024' } }), null);

    expect(preset).not.toBeNull();
    expect(preset).toBe(canonical);
  });

  /**
   * **The table carries only what is sourced, and every other preset is
   * `null`.** §8 (amended): a preset-to-pixels table carries `sourceUrl` and
   * `verifiedOn` and is per endpoint. Nothing offline sources any preset but
   * `square_hd`, and an earlier version of this suite asserted the opposite —
   * that six presets all resolved — off a table whose `square = 512×512` row
   * appears nowhere in the installed `@fal-ai/client@1.10.1` package, whose
   * one preset-resolving declaration says `square = 768×768`, and whose enum is
   * not closed (`portrait_9_16` exists). This is the assertion that keeps an
   * unsourced row out.
   */
  it('resolves ONLY the sourced preset, and prices every unsourced one null', () => {
    for (const id of [SEEDREAM, 'openai/gpt-image-2/edit']) {
      const d = descriptor(id);
      expect(d.price(request(d.id, { params: { image_size: 'square_hd' } }), null)).not.toBeNull();
      for (const preset of ['square', 'portrait_4_3', 'portrait_16_9', 'landscape_4_3', 'landscape_16_9', 'portrait_9_16']) {
        expect(d.price(request(d.id, { params: { image_size: preset } }), null)).toBeNull();
      }
    }
  });

  /**
   * The endpoints with no sourced preset table resolve **no** preset at all —
   * a global map is what §8 forbids, and its absence has to be observable
   * rather than merely intended.
   */
  it('resolves no preset on an endpoint that carries no preset table', () => {
    const d = descriptor('fal-ai/flux-2/flash/edit');
    // Priced from the request alone (no billed units), so the area is what
    // decides: a preset it cannot source yields null, `WxH` still prices.
    expect(d.price(request(d.id, { params: { image_size: 'square_hd' }, referenceUrls: ['a'] }), null)).toBeNull();
    expect(d.price(request(d.id, { params: { image_size: '1024x1024' }, referenceUrls: ['a'] }), null)).not.toBeNull();
  });

  it('prices `square_hd` on gpt-image-2’s 1024² row — the preset IS that resolution', () => {
    const d = descriptor('openai/gpt-image-2/edit');
    // 1024² at the default quality `high` = $0.219, whichever spelling asked.
    expect(d.price(request(d.id, { params: { image_size: 'square_hd' } }), null)).toBeCloseTo(0.219, 10);
  });

  it('still reads the object spelling { width, height }', () => {
    const d = descriptor(SEEDREAM);
    expect(d.price(request(d.id, { params: { image_size: { width: 1024, height: 1024 } } }), null)).toBeCloseTo(0.0675, 10);
  });

  it('prices an UNKNOWN preset null rather than guessing a resolution', () => {
    // §8 forbids inventing a resolution: a wrong area is worse than no cost,
    // because a number is believed. A preset the table does not carry — a fal
    // enum member added after this row was verified — must fall to null.
    const d = descriptor(SEEDREAM);
    expect(d.price(request(d.id, { params: { image_size: 'cinema_21_9' } }), null)).toBeNull();
    expect(d.price(request(d.id, { params: { image_size: '' } }), null)).toBeNull();
  });

  /**
   * The `square_hd` row is the only one carried, and this is the corroboration
   * it is carried on: the sole preset-resolving declaration in the installed
   * package states `square_hd=1024x1024`, and this endpoint's own published
   * price row is keyed on 1048576 = 1024². Read from the package at test time,
   * so a dependency bump that changes it fails here rather than silently
   * leaving the source stale.
   */
  it('agrees with the installed @fal-ai/client declaration that square_hd is 1024×1024', () => {
    // Via the package's own entry point, then up to its root: the declarations
    // — and `package.json` itself — sit outside the `exports` map, so neither
    // subpath resolves directly.
    const resolve = createRequire(import.meta.url);
    const entry = resolve.resolve('@fal-ai/client');
    const marker = `${path.sep}@fal-ai${path.sep}client${path.sep}`;
    const packageRoot = entry.slice(0, entry.indexOf(marker) + marker.length);
    const declarations = readFileSync(path.join(packageRoot, 'src', 'types', 'endpoints.d.ts'), 'utf8');

    expect(declarations).toContain('square_hd=1024x1024');
    // The dropped row's value is not in the package at all; the value that IS
    // there for `square` contradicts it — which is why it was dropped.
    expect(declarations).not.toContain('square=512x512');
    expect(declarations).toContain('square=768x768');
  });
});

/**
 * Contract §8, amended 2026-08-16: "a missing pricing input yields
 * `costUsd: null` … **But it must not be silent.**" `pricingParams` is what
 * makes that decidable — `price()` returning `null` cannot be told apart from
 * "the vendor did not bill". The warning itself is `run`'s and is pinned in
 * `run.unit.test.ts`.
 */
describe('pricingParams — the declared inputs whose absence blanks a cost column', () => {
  it('names image_size on exactly the two descriptors that cannot price without it', () => {
    const declared = ENDPOINT_DESCRIPTORS.filter((d) => (d.pricingParams ?? []).length > 0).map((d) => d.id);

    expect(declared).toEqual(['openai/gpt-image-2/edit', 'bytedance/seedream/v5/pro/edit']);
  });

  it('reports a declared param the request does not carry, and nothing otherwise', () => {
    const d = descriptor('openai/gpt-image-2/edit');

    expect(missingPricingParams(d, {})).toEqual(['image_size']);
    expect(missingPricingParams(d, { quality: 'high' })).toEqual(['image_size']);
    expect(missingPricingParams(d, { image_size: 'square_hd' })).toEqual([]);
  });

  it('treats a key present but undefined as missing — the composition carries the key either way', () => {
    expect(missingPricingParams(descriptor('openai/gpt-image-2/edit'), { image_size: undefined })).toEqual(['image_size']);
  });

  it('is empty for a descriptor that declares none, so the caller needs no endpoint knowledge', () => {
    for (const id of ['fal-ai/flux-2/flash/edit', 'fal-ai/flux-2-max/edit', 'fal-ai/nano-banana-pro/edit']) {
      expect(missingPricingParams(descriptor(id), {})).toEqual([]);
    }
  });

  /**
   * The rule that keeps the table honest: a descriptor declares a pricing param
   * only where supplying it actually changes the answer from `null` to a
   * number. A declaration that does not is noise, and noise is how a warning
   * gets ignored.
   */
  it('every declared param, once supplied, turns a null price into a number', () => {
    for (const d of ENDPOINT_DESCRIPTORS) {
      if ((d.pricingParams ?? []).length === 0) continue;
      expect(d.price(request(d.id), null)).toBeNull();
      expect(d.price(request(d.id, { params: { image_size: 'square_hd' } }), null)).not.toBeNull();
    }
  });
});

describe('cap resolution (contract §2, step 1.4)', () => {
  it('returns the published cap when no override is present', () => {
    expect(resolveReferenceCap({ descriptor: descriptor('fal-ai/flux-2/flash/edit') })).toBe(4);
    expect(resolveReferenceCap({ descriptor: descriptor('fal-ai/flux-2-max/edit') })).toBe(
      'unknown',
    );
  });

  it('lets an override supply a cap the vendor does not publish', () => {
    expect(
      resolveReferenceCap({
        descriptor: descriptor('fal-ai/nano-banana-pro/edit'),
        referenceCapOverride: 9,
      }),
    ).toBe(9);
  });

  it('refuses an override on a published cap with E_CAP_OVERRIDE_INVALID', () => {
    const failure = caught(() =>
      resolveReferenceCap({
        descriptor: descriptor('fal-ai/flux-2/flash/edit'),
        referenceCapOverride: 9,
      }),
    );
    expect(failure.code).toBe('E_CAP_OVERRIDE_INVALID');
    expect(failure.message).toContain('fal-ai/flux-2/flash/edit');
    expect(failure.message).toContain('4');
  });

  it('rejects an override that is not a positive integer', () => {
    const d = descriptor('fal-ai/flux-2-max/edit');
    expect(caught(() => resolveReferenceCap({ descriptor: d, referenceCapOverride: 0 })).code).toBe(
      'E_CAP_OVERRIDE_INVALID',
    );
    expect(
      caught(() => resolveReferenceCap({ descriptor: d, referenceCapOverride: 2.5 })).code,
    ).toBe('E_CAP_OVERRIDE_INVALID');
  });
});

describe('cap enforcement (steps 1.4 and 1.5)', () => {
  it('accepts a request exactly at a published cap', () => {
    expect(() =>
      assertReferenceCap({
        descriptor: descriptor('fal-ai/flux-2/flash/edit'),
        referenceCount: 4,
      }),
    ).not.toThrow();
  });

  it('refuses a request over a published cap with E_CAP_EXCEEDED, naming endpoint and cap', () => {
    const failure = caught(() =>
      assertReferenceCap({
        descriptor: descriptor('bytedance/seedream/v5/pro/edit'),
        referenceCount: 11,
      }),
    );
    expect(failure.code).toBe('E_CAP_EXCEEDED');
    expect(failure.message).toContain('bytedance/seedream/v5/pro/edit');
    expect(failure.message).toContain('10');
    expect(failure.message).toContain('11');
  });

  it('refuses an `unknown` cap carrying references with E_CAP_UNKNOWN', () => {
    const d = descriptor('fal-ai/nano-banana-pro/edit');
    const failure = caught(() => assertReferenceCap({ descriptor: d, referenceCount: 9 }));
    expect(failure.code).toBe('E_CAP_UNKNOWN');
    expect(failure.message).toContain('fal-ai/nano-banana-pro/edit');
    expect(failure.message.toLowerCase()).toContain('unpublished');
    // The refusal surfaces the capNote so the reader knows what to go and read.
    expect(failure.message).toContain('Gemini 3.1 Flash Lite');
  });

  it('allows an `unknown` cap when the request carries no references', () => {
    expect(() =>
      assertReferenceCap({
        descriptor: descriptor('fal-ai/flux-2-max/edit'),
        referenceCount: 0,
      }),
    ).not.toThrow();
  });

  it('lets an override suppress E_CAP_UNKNOWN and become the compared value', () => {
    const d = descriptor('fal-ai/nano-banana-pro/edit');
    expect(() =>
      assertReferenceCap({ descriptor: d, referenceCount: 9, referenceCapOverride: 9 }),
    ).not.toThrow();
    const failure = caught(() =>
      assertReferenceCap({ descriptor: d, referenceCount: 10, referenceCapOverride: 9 }),
    );
    expect(failure.code).toBe('E_CAP_EXCEEDED');
    expect(failure.message).toContain('9');
  });

  it('validates the whole cross-product and names the failing arm and subject', () => {
    const cells = [
      {
        descriptor: descriptor('openai/gpt-image-2/edit'),
        referenceCount: 9,
        armId: 'gpt',
        subjectId: 'S1',
      },
      {
        descriptor: descriptor('fal-ai/flux-2/flash/edit'),
        referenceCount: 9,
        armId: 'flash',
        subjectId: 'S2',
      },
    ];
    const failure = caught(() => {
      validateReferenceCaps(cells);
    });
    expect(failure.code).toBe('E_CAP_EXCEEDED');
    expect(failure.message).toContain('flash');
    expect(failure.message).toContain('S2');
  });

  it('passes a cross-product that is entirely within cap', () => {
    expect(() => {
      validateReferenceCaps([
        { descriptor: descriptor('openai/gpt-image-2/edit'), referenceCount: 16 },
        { descriptor: descriptor('bytedance/seedream/v5/pro/edit'), referenceCount: 10 },
      ]);
    }).not.toThrow();
  });
});

describe('reference sequencing by `order` (step 1.5)', () => {
  it('merges shared references and sorts by `order` ascending', () => {
    const sequenced = resolveReferences({
      descriptor: descriptor('openai/gpt-image-2/edit'),
      subjectReferences: [ref('face-front', 1), ref('face-profile', 3)],
      sharedReferences: [ref('plate', 2)],
    });
    expect(sequenced.map((r) => r.id)).toEqual(['face-front', 'plate', 'face-profile']);
  });

  it('breaks ties by declaration order, subject references first', () => {
    const sequenced = resolveReferences({
      descriptor: descriptor('openai/gpt-image-2/edit'),
      subjectReferences: [ref('s1', 5), ref('s2', 5)],
      sharedReferences: [ref('h1', 5), ref('h2', 5)],
    });
    expect(sequenced.map((r) => r.id)).toEqual(['s1', 's2', 'h1', 'h2']);
  });

  it('does not mutate the caller’s arrays', () => {
    const subjectReferences = [ref('b', 2), ref('a', 1)];
    resolveReferences({
      descriptor: descriptor('openai/gpt-image-2/edit'),
      subjectReferences,
    });
    expect(subjectReferences.map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('sequences a request exactly at cap', () => {
    const sequenced = resolveReferences({
      descriptor: descriptor('fal-ai/flux-2/flash/edit'),
      subjectReferences: refs(4),
    });
    expect(sequenced).toHaveLength(4);
  });

  it('fails over cap with E_CAP_EXCEEDED rather than truncating', () => {
    const failure = caught(() =>
      resolveReferences({
        descriptor: descriptor('fal-ai/flux-2/flash/edit'),
        subjectReferences: refs(3),
        sharedReferences: refs(3),
      }),
    );
    expect(failure.code).toBe('E_CAP_EXCEEDED');
    expect(failure.message).toContain('fal-ai/flux-2/flash/edit');
    expect(failure.message).toContain('4');
    expect(failure.message).toContain('6');
  });

  it('refuses an `unknown` cap with references before sequencing anything', () => {
    const failure = caught(() =>
      resolveReferences({
        descriptor: descriptor('fal-ai/flux-2-max/edit'),
        subjectReferences: refs(2),
      }),
    );
    expect(failure.code).toBe('E_CAP_UNKNOWN');
    expect(failure.message).toContain('fal-ai/flux-2-max/edit');
  });

  it('sequences an `unknown` cap once an override supplies the number', () => {
    const sequenced = resolveReferences({
      descriptor: descriptor('fal-ai/nano-banana-pro/edit'),
      subjectReferences: [ref('c', 30), ref('a', 10)],
      sharedReferences: [ref('b', 20)],
      referenceCapOverride: 9,
    });
    expect(sequenced.map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });
});
