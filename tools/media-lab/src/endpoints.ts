/**
 * The endpoint descriptor table (contract.md §8) and the two rules that guard
 * it: the reference cap (steps 1.4 and 1.5) and the explicit `order` sequence
 * (step 1.5).
 *
 * The table is the tool's durable asset. It is hand-maintained on purpose:
 * only one of the five endpoints publishes a machine-checkable `maxItems`, so
 * schema-derived validation is available for that one alone (contract §8).
 *
 * Every value here reproduces contract §8's candidate table, re-verified
 * against the vendors' published schemas on 2026-08-16 and logged in
 * `measurements.md`'s "Endpoint descriptors — verification log".
 */

import { MediaLabError } from './errors.js';
import { isRecord } from './internal.js';
import type { EndpointDescriptor, IsoDate, ProviderRequest } from './types.js';

/**
 * fal's published OpenAPI document for one endpoint — the machine-readable
 * source every cap, truncation side and parameter name was read from.
 */
function falOpenApiUrl(endpointId: string): string {
  return `https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${endpointId}`;
}

/**
 * One endpoint's **named `image_size` presets**, resolved to pixels, carrying
 * the same provenance a descriptor row carries.
 *
 * Contract §8 (amended 2026-08-16): "Any table that maps a preset name to
 * pixels carries `sourceUrl` and `verifiedOn`, exactly as a descriptor does,
 * and is declared **per endpoint** rather than globally. It decides money by the
 * same route the descriptor table does, so it earns the same provenance — and
 * fal's presets are per-endpoint, which one global map cannot express."
 *
 * **Per-endpoint is not a formality here, it is measured.** The installed
 * `@fal-ai/client@1.10.1` declarations resolve `square` to **768×768** for
 * `RealtimeEditInput` (`src/types/endpoints.d.ts:29991`, "square=768x768,
 * square_hd=1024x1024"), while other endpoints bound `image_size` differently
 * again (`:14072` requires total pixels between 768² and 1280²). One global map
 * cannot hold both, and the map this replaced asserted `square = 512×512`,
 * a value that appears **nowhere** in the package.
 */
interface PresetTable {
  /** Preset name → dimensions. A name absent here resolves to `null`. */
  presets: Record<string, { width: number; height: number }>;
  /** The **vendor's** document a re-verification reads, per endpoint. */
  sourceUrl: string;
  /** When the rows below were last checked, and by what — see `note`. */
  verifiedOn: IsoDate;
  /** Exactly what was and was not established, in prose. Never a claim beyond it. */
  note: string;
}

/**
 * What was actually established for the two rows below, stated once so neither
 * copy overstates it.
 *
 * - **Established:** `square_hd = 1024×1024`. The installed
 *   `@fal-ai/client@1.10.1` declarations state it verbatim for another endpoint
 *   (`src/types/endpoints.d.ts:29991`), and it is corroborated in this file by
 *   the only published `gpt-image-2` price row, which is keyed on 1048576 =
 *   1024².
 * - **NOT established:** that this holds for *these two* endpoints' own
 *   schemas. Neither `openai/gpt-image-2/edit` nor
 *   `bytedance/seedream/v5/pro/edit` appears **anywhere** in the installed
 *   package (0 occurrences each), so nothing offline speaks for them directly,
 *   and fal's presets are per-endpoint.
 * - **NOT established:** any other preset's dimensions. An earlier version of
 *   this table carried five more rows and described them as machine-verified;
 *   they were not. The enum is not closed either — `portrait_9_16` exists at
 *   `:14072` — so "these six and no others" was also false. Unsourced rows are
 *   **deleted** rather than kept: §8 forbids guessing a resolution, and a wrong
 *   area is worse than no cost because a number is believed. Every preset this
 *   table does not carry prices `null`, which §8 requires.
 *
 * **Re-verify against each endpoint's own fal document before spend.** This was
 * written with no network access; `sourceUrl` names where that check goes.
 */
const PRESET_PROVENANCE =
  'square_hd = 1024x1024 is corroborated offline twice: verbatim in the installed @fal-ai/client@1.10.1 ' +
  'declarations for another endpoint (src/types/endpoints.d.ts:29991) and by this endpoint table\'s own ' +
  '1048576-keyed price row. It is NOT verified against this endpoint\'s own fal document — neither ' +
  'endpoint that consults a preset table appears in the installed package at all — and fal\'s preset ' +
  'dimensions are per-endpoint, so this row needs confirming at sourceUrl before spend. Every other ' +
  'preset is unsourced and therefore absent: it resolves to null rather than to a guessed area.';

/** `openai/gpt-image-2/edit`'s presets. Only the sourced row is carried. */
const GPT_IMAGE_2_PRESETS: PresetTable = {
  presets: { square_hd: { width: 1024, height: 1024 } },
  sourceUrl: falOpenApiUrl('openai/gpt-image-2/edit'),
  verifiedOn: '2026-08-16',
  note: PRESET_PROVENANCE,
};

/** `bytedance/seedream/v5/pro/edit`'s presets. Only the sourced row is carried. */
const SEEDREAM_PRESETS: PresetTable = {
  presets: { square_hd: { width: 1024, height: 1024 } },
  sourceUrl: falOpenApiUrl('bytedance/seedream/v5/pro/edit'),
  verifiedOn: '2026-08-16',
  note: PRESET_PROVENANCE,
};

/**
 * The requested output area in pixels, read from fal's standard `image_size`
 * parameter in the spellings contract §8 names — `"<width>x<height>"`,
 * `{ width, height }`, and a named preset **where this endpoint has a sourced
 * table for it**.
 *
 * `null` when the request names no size, or names a preset the endpoint's table
 * does not carry, or when the endpoint has no preset table at all — which is
 * what makes an area-priced descriptor return `null` rather than guess.
 */
function readPixelArea(
  params: Record<string, unknown>,
  presets: PresetTable | null = null,
): number | null {
  const size = params['image_size'];
  if (typeof size === 'string') {
    const match = /^(\d+)\s*[x×]\s*(\d+)$/.exec(size);
    if (match !== null) return Number(match[1]) * Number(match[2]);
    // A string that is not `WxH` is a named preset — the spelling fal's own
    // documentation and its default values use.
    const preset = presets?.presets[size];
    return preset === undefined ? null : preset.width * preset.height;
  }
  if (isRecord(size)) {
    const width = size['width'];
    const height = size['height'];
    if (typeof width === 'number' && typeof height === 'number') return width * height;
  }
  return null;
}

/**
 * The requested output size in megapixels, or `null` when it is not named.
 *
 * It passes **no** preset table: its one caller is `fal-ai/flux-2/flash/edit`,
 * for which nothing offline sources a preset's dimensions, and §8 admits a
 * preset table only with provenance. A preset there prices `null` — and that
 * column is filled from the response's billed megapixels anyway, which is why
 * the descriptor declares no `pricingParams`.
 */
function readOutputMegapixels(params: Record<string, unknown>): number | null {
  const area = readPixelArea(params);
  return area === null ? null : area / 1_000_000;
}

/** How many references are billed beyond the free first one. */
function extraInputCount(req: ProviderRequest): number {
  return Math.max(0, req.referenceUrls.length - 1);
}

/**
 * `openai/gpt-image-2/edit` — a per-image table keyed by resolution × quality.
 * Only the 1024² row is published in the verified source, and no default
 * resolution is documented, so any other request is not computable and prices
 * `null`. `quality` defaults to `high` (contract §8).
 *
 * The published prompt-token component is **not** included: `price()` receives
 * the request and the billed units, neither of which carries a token count, so
 * the returned number is the image component alone.
 */
const GPT_IMAGE_2_PRICE_USD: Record<string, Record<string, number>> = {
  '1048576': { low: 0.015, medium: 0.061, high: 0.219 },
};

function priceGptImage2(req: ProviderRequest, _billableUnits: number | null): number | null {
  const area = readPixelArea(req.params, GPT_IMAGE_2_PRESETS);
  if (area === null) return null;
  const row = GPT_IMAGE_2_PRICE_USD[String(area)];
  if (row === undefined) return null;
  const quality = req.params['quality'] ?? 'high';
  if (typeof quality !== 'string') return null;
  return row[quality] ?? null;
}

/**
 * `bytedance/seedream/v5/pro/edit` — per output by area, plus $0.0045 for every
 * input after the free first one. Above 2048² nothing is published, so the
 * price is `null`.
 */
const SEEDREAM_EXTRA_INPUT_USD = 0.0045;

function priceSeedream(req: ProviderRequest, _billableUnits: number | null): number | null {
  const area = readPixelArea(req.params, SEEDREAM_PRESETS);
  if (area === null) return null;
  let output: number;
  if (area <= 1536 * 1536) output = 0.0675;
  else if (area <= 2048 * 2048) output = 0.135;
  else return null;
  return output + extraInputCount(req) * SEEDREAM_EXTRA_INPUT_USD;
}

/**
 * `fal-ai/flux-2/flash/edit` — $0.005 per megapixel of input **and** output,
 * with inputs resized to 1 MP. The billed units are those processed
 * megapixels; without the header the request still yields them, because the
 * input side is 1 MP per reference by documented behaviour.
 */
const FLUX_2_FLASH_USD_PER_MP = 0.005;

function priceFlux2Flash(req: ProviderRequest, billableUnits: number | null): number | null {
  if (billableUnits !== null) return FLUX_2_FLASH_USD_PER_MP * billableUnits;
  const output = readOutputMegapixels(req.params);
  if (output === null) return null;
  return FLUX_2_FLASH_USD_PER_MP * (req.referenceUrls.length + output);
}

/**
 * `fal-ai/flux-2-max/edit` — the first processed megapixel costs $0.07 and each
 * additional one $0.03; inputs count toward the processed total. fal documents
 * no input resizing for this endpoint, so reference megapixels cannot be
 * derived from the request — without the billed units the cost is `null`.
 */
function priceFlux2Max(_req: ProviderRequest, billableUnits: number | null): number | null {
  if (billableUnits === null) return null;
  if (billableUnits <= 0) return 0;
  return 0.07 + (billableUnits - 1) * 0.03;
}

/**
 * `fal-ai/nano-banana-pro/edit` — $0.15 per image, doubled at 4K. The
 * `resolution` enum is 1K/2K/4K and defaults to 1K.
 */
const NANO_BANANA_MULTIPLIER: Record<string, number> = { '1K': 1, '2K': 1, '4K': 2 };

function priceNanoBananaPro(req: ProviderRequest, _billableUnits: number | null): number | null {
  const resolution = req.params['resolution'] ?? '1K';
  if (typeof resolution !== 'string') return null;
  const multiplier = NANO_BANANA_MULTIPLIER[resolution];
  if (multiplier === undefined) return null;
  return 0.15 * multiplier;
}

/**
 * The five candidates, in contract §8's order. `sourceUrl` cites the **vendor**,
 * never a wiki anchor: Phase 7 rewrites `harness.md`, and a cross-reference into
 * a rewritten anchor fails silently.
 *
 * `verifiedOn` is carried **per row**. A shared constant re-dates all five the
 * moment one endpoint is re-verified alone, which is the ordinary case: the
 * table decays row by row as each vendor changes its own schema.
 */
export const ENDPOINT_DESCRIPTORS: readonly EndpointDescriptor[] = [
  {
    id: 'openai/gpt-image-2/edit',
    referenceCap: 16,
    referenceParam: 'image_urls',
    outputCountParam: 'num_images',
    truncation: 'reject',
    supportsSeed: false,
    modality: 'image',
    outputExt: 'png',
    outputFormat: 'png',
    price: priceGptImage2,
    // Billing is keyed by resolution × quality: `quality` has a documented
    // default (`high`) and the resolution has none, so an arm that names no
    // `image_size` prices `null` on every row however the call goes. §8's
    // load-time warning is what tells the study that before it spends.
    pricingParams: ['image_size'],
    source:
      "fal's published OpenAPI document for the endpoint: a real `maxItems: 16` constraint on `image_urls` — the only machine-checkable cap of the five — so an over-cap request is a validation reject rather than a silent truncation. Billing is a per-image table keyed by resolution × quality (1024²: low $0.015 / medium $0.061 / high $0.219) plus prompt tokens; `quality` defaults to `high`.",
    sourceUrl: falOpenApiUrl('openai/gpt-image-2/edit'),
    verifiedOn: '2026-08-16',
  },
  {
    id: 'bytedance/seedream/v5/pro/edit',
    referenceCap: 10,
    referenceParam: 'image_urls',
    outputCountParam: 'num_images',
    truncation: 'keeps-last',
    supportsSeed: false,
    modality: 'image',
    outputExt: 'jpg',
    outputFormat: 'jpeg',
    price: priceSeedream,
    // Priced per output **by area**, and the response's billed units do not
    // carry one — no `image_size`, no cost, on every row.
    pricingParams: ['image_size'],
    source:
      "fal's published OpenAPI document for the endpoint: the cap of 10 is in the schema `description` prose, not a `maxItems` constraint, and the same prose states only the last 10 are used — a silent truncation from the front. Billing is $0.0675 per output up to 1536², $0.135 from 1536² to 2048²; the first input is free and each additional input adds $0.0045.",
    sourceUrl: falOpenApiUrl('bytedance/seedream/v5/pro/edit'),
    verifiedOn: '2026-08-16',
  },
  {
    id: 'fal-ai/flux-2/flash/edit',
    referenceCap: 4,
    referenceParam: 'image_urls',
    outputCountParam: 'num_images',
    truncation: 'keeps-first',
    supportsSeed: true,
    modality: 'image',
    outputExt: 'png',
    outputFormat: 'png',
    price: priceFlux2Flash,
    // No `pricingParams`: the billed megapixels the response carries price this
    // endpoint on their own, so an arm naming no `image_size` still fills its
    // cost column. Declaring one here would warn every study about a column
    // that prices fine, which is the fastest way to have the warning ignored.
    source:
      "fal's published OpenAPI document for the endpoint: the cap of 4 is in the schema `description` prose, not a `maxItems` constraint, and the same prose states only the first 4 will be used — a silent truncation from the back, the opposite end to seedream's. Billing is $0.005 per megapixel of input and output, with inputs resized to 1 MP.",
    sourceUrl: falOpenApiUrl('fal-ai/flux-2/flash/edit'),
    verifiedOn: '2026-08-16',
  },
  {
    id: 'fal-ai/flux-2-max/edit',
    referenceCap: 'unknown',
    capNote:
      "Black Forest Labs' own FLUX.2 image-editing reference publishes 8 — \"up to 8 via API, up to 10 in the playground\" — and its API enumerates exactly `input_image` … `input_image_8`, a structural cap with no ninth slot (https://docs.bfl.ai/flux_2/flux2_image_editing). That number does not transfer: fal exposes this endpoint as a single unbounded `image_urls` array, a different request shape BFL's slot structure does not govern, and fal documents no mapping between the two. So the cap stays 'unknown' and the endpoint refuses to send references until a study supplies a `referenceCapOverride` it owns the measurement for.",
    // The decisive cap fact here is BFL's, not fal's, so it carries its own
    // machine-checkable citation rather than living in the note's prose alone.
    capSourceUrl: 'https://docs.bfl.ai/flux_2/flux2_image_editing',
    referenceParam: 'image_urls',
    outputCountParam: null,
    truncation: 'unknown',
    supportsSeed: true,
    modality: 'image',
    outputExt: 'jpg',
    outputFormat: 'jpeg',
    price: priceFlux2Max,
    // No `pricingParams`: this one prices from the billed units alone and reads
    // no request param at all, so there is no input a study could be missing.
    source:
      "fal's published OpenAPI document for the endpoint: `image_urls` is an unbounded array with no `maxItems` and no cap in its `description`, and it is the one candidate exposing no output-count parameter — so the request omits it and relies on the multi-output assertion alone. Billing is $0.07 for the first processed megapixel and $0.03 for each additional one; inputs count toward the processed total.",
    sourceUrl: falOpenApiUrl('fal-ai/flux-2-max/edit'),
    verifiedOn: '2026-08-16',
  },
  {
    id: 'fal-ai/nano-banana-pro/edit',
    referenceCap: 'unknown',
    capNote:
      "Google's \"up to 14 reference images\" is a family-level figure over a per-model table, and the column that reaches 14 is Gemini 3.1 Flash Lite — not the model behind this endpoint. Gemini 3 Pro Image publishes up to 6 object images and up to 5 character images, and no per-model total; style is unpublished (N/A) for this model rather than capped at 3, and the familiar 6 + 5 + 3 = 14 arithmetic is assembled across three different model columns (https://ai.google.dev/gemini-api/docs/image-generation). Against those numbers characters = 5 is the single binding at-ceiling category, and a layout guide is uncategorised — no layout, composition, pose or control-image row exists in the section. Nothing is API-enforced: Google frames the numbers as quality guidance and fal's schema carries no constraint, which is exactly the silent-truncation risk 'unknown' exists to refuse. A study opts in per arm with a `referenceCapOverride` for the mix it measured.",
    // The decisive cap facts are Google's per-model numbers, not fal's schema.
    capSourceUrl: 'https://ai.google.dev/gemini-api/docs/image-generation',
    referenceParam: 'image_urls',
    outputCountParam: 'num_images',
    truncation: 'unknown',
    supportsSeed: true,
    modality: 'image',
    outputExt: 'png',
    outputFormat: 'png',
    price: priceNanoBananaPro,
    // No `pricingParams`: the one param it reads, `resolution`, has a
    // documented default (1K), so an arm that omits it still prices.
    source:
      "fal's published OpenAPI document for the endpoint: `image_urls` carries no `maxItems` and its description names neither people nor any limit, so the cap is unpublished on fal and Google's own reference is per-model guidance rather than an enforced constraint. Billing is $0.15 per image, doubled at 4K; the `resolution` enum is 1K/2K/4K and defaults to 1K.",
    sourceUrl: falOpenApiUrl('fal-ai/nano-banana-pro/edit'),
    verifiedOn: '2026-08-16',
  },
];

/** The descriptor for an endpoint id, or `undefined` when none matches. */
export function findDescriptor(id: string): EndpointDescriptor | undefined {
  return ENDPOINT_DESCRIPTORS.find((descriptor) => descriptor.id === id);
}

/**
 * The descriptor for an endpoint id, refusing an unknown one with
 * `E_ENDPOINT_UNKNOWN` (contract §1, checked at config load).
 */
export function requireDescriptor(id: string): EndpointDescriptor {
  const descriptor = findDescriptor(id);
  if (descriptor === undefined) {
    throw new MediaLabError(
      'E_ENDPOINT_UNKNOWN',
      `no descriptor matches the endpoint '${id}'. Known endpoints: ${ENDPOINT_DESCRIPTORS.map((d) => d.id).join(', ')}`,
    );
  }
  return descriptor;
}

/**
 * Which of the descriptor's declared {@link EndpointDescriptor.pricingParams}
 * the composed request params do **not** carry, in declaration order.
 *
 * Pure and total: a descriptor declaring none yields `[]`, which is why the
 * caller can run this over every arm without knowing which endpoints price off
 * request params. It is a *warning* input and never a refusal — contract §8
 * keeps `costUsd: null` legitimate, and a study may accept a blank cost column.
 *
 * A param present but set to `undefined` counts as missing: `{...arm.params}`
 * composition (contract §2) carries the key either way, and a value of
 * `undefined` is not a pricing input.
 */
export function missingPricingParams(
  descriptor: EndpointDescriptor,
  params: Record<string, unknown>,
): string[] {
  return (descriptor.pricingParams ?? []).filter((name) => params[name] === undefined);
}

/** A per-arm cap override, valid only where the descriptor publishes none. */
export interface CapResolution {
  descriptor: EndpointDescriptor;
  /** `run.config.ts`'s optional per-arm `referenceCapOverride` (contract §2). */
  referenceCapOverride?: number | undefined;
  /** The arm's id, for the message — omitted where there is no arm yet. */
  armId?: string | undefined;
}

/** A `<endpoint>` or `<armId> (<endpoint>)` locator for a refusal message. */
function locate(input: { descriptor: EndpointDescriptor; armId?: string | undefined }): string {
  return input.armId === undefined
    ? input.descriptor.id
    : `arm '${input.armId}' (${input.descriptor.id})`;
}

/**
 * The cap a request is measured against: the descriptor's published cap, or the
 * arm's override where the descriptor publishes none.
 *
 * Refuses with `E_CAP_OVERRIDE_INVALID` when an override sits on a descriptor
 * that publishes a cap — an override can never raise a published one
 * (contract §2). **Phase 2's config loader calls this at load time**, which is
 * where the contract checks that code.
 */
export function resolveReferenceCap(input: CapResolution): number | 'unknown' {
  const { descriptor, referenceCapOverride } = input;
  if (referenceCapOverride === undefined) return descriptor.referenceCap;

  if (descriptor.referenceCap !== 'unknown') {
    throw new MediaLabError(
      'E_CAP_OVERRIDE_INVALID',
      `${locate(input)} sets referenceCapOverride, but the endpoint publishes a reference cap of ${String(descriptor.referenceCap)}. An override supplies a cap the vendor does not publish; it can never raise one that is published.`,
    );
  }
  if (!Number.isInteger(referenceCapOverride) || referenceCapOverride < 1) {
    throw new MediaLabError(
      'E_CAP_OVERRIDE_INVALID',
      `${locate(input)} sets referenceCapOverride to ${String(referenceCapOverride)}; it must be a positive integer.`,
    );
  }
  return referenceCapOverride;
}

/** One resolved cross-product cell, as the cap validation sees it. */
export interface ReferenceCapCell extends CapResolution {
  /** How many references the request would carry, after the merge. */
  referenceCount: number;
  /** The subject's id, for the message. */
  subjectId?: string | undefined;
}

function cellLocator(cell: ReferenceCapCell): string {
  const base = locate(cell);
  return cell.subjectId === undefined ? base : `${base}, subject '${cell.subjectId}'`;
}

/**
 * Refuses one cell whose references cannot be sent:
 *
 * - `E_CAP_UNKNOWN` — the cap is unpublished and the request carries
 *   references. The message names the endpoint, says the cap is unpublished and
 *   surfaces the `capNote`, so the reader knows what to go and read.
 * - `E_CAP_EXCEEDED` — the request exceeds the resolved cap. The message names
 *   the endpoint and the cap.
 *
 * A request carrying no references is always fine: an unpublished cap only
 * matters when there is something to truncate.
 */
export function assertReferenceCap(cell: ReferenceCapCell): void {
  const cap = resolveReferenceCap(cell);
  if (cell.referenceCount === 0) return;

  if (cap === 'unknown') {
    const note = cell.descriptor.capNote;
    throw new MediaLabError(
      'E_CAP_UNKNOWN',
      `${cellLocator(cell)} carries ${String(cell.referenceCount)} reference(s), but ${cell.descriptor.id}'s reference cap is unpublished, so the request is refused rather than silently truncated. Supply a referenceCapOverride on the arm once a study has measured the mix.${note === undefined ? '' : ` Why it is unpublished: ${note}`}`,
    );
  }
  if (cell.referenceCount > cap) {
    throw new MediaLabError(
      'E_CAP_EXCEEDED',
      `${cellLocator(cell)} carries ${String(cell.referenceCount)} references, over ${cell.descriptor.id}'s reference cap of ${String(cap)}.`,
    );
  }
}

/**
 * Validates every cell of the resolved cross-product **before any call**
 * (contract §1), so one bad arm aborts the run rather than failing a cell
 * mid-flight. Phase 3's runner calls this; it is deliberately a pure function
 * over the cross-product rather than a check buried in the provider.
 */
export function validateReferenceCaps(cells: readonly ReferenceCapCell[]): void {
  for (const cell of cells) assertReferenceCap(cell);
}

/** The one field the sequencing rule reads off a reference (contract §2). */
export interface OrderedReference {
  order: number;
}

/** The inputs to one cell's reference sequence. */
export interface ReferenceSequence<T extends OrderedReference> extends CapResolution {
  subjectReferences?: readonly T[] | undefined;
  sharedReferences?: readonly T[] | undefined;
  subjectId?: string | undefined;
}

/**
 * The array as sent: the subject's references and `sharedReferences` merged and
 * sorted by `order` ascending, ties broken by declaration order — a stable sort,
 * with the subject's own references declared first (contract §2).
 *
 * The cap is enforced on the merged count **before** the sequence is returned,
 * so `order` never causes an over-cap request to be sent; it only fixes the
 * sequence within the cap. Note that `referenceHashes` is ordered as sent and
 * is part of `requestKey` (contract §5), so changing `order` changes the key.
 */
export function resolveReferences<T extends OrderedReference>(input: ReferenceSequence<T>): T[] {
  const merged = [...(input.subjectReferences ?? []), ...(input.sharedReferences ?? [])];
  assertReferenceCap({
    descriptor: input.descriptor,
    referenceCapOverride: input.referenceCapOverride,
    armId: input.armId,
    subjectId: input.subjectId,
    referenceCount: merged.length,
  });
  // Array.prototype.sort is required to be stable, so equal `order` values keep
  // declaration order without a decorate-sort-undecorate pass.
  return merged.sort((left, right) => left.order - right.order);
}
