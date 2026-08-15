/**
 * The shared type surface, transcribed from contract.md §8 (the descriptor and
 * the `Provider` seam), §2 (the role enum) and §6 (the manifest outcome).
 *
 * The contract is normative: nothing here adds a field, renames one, or widens
 * an optionality the contract did not declare.
 */

/**
 * A `YYYY-MM-DD` calendar date. Narrow enough to reject prose in a descriptor's
 * `verifiedOn`, which is the failure it exists to catch.
 */
export type IsoDate = `${number}-${number}-${number}`;

/**
 * Roles label references in `run.config.ts` and in `--dry-run` output
 * (contract §2). Closed set. Roles never reach the manifest or the sheet — the
 * sheet renders outputs, and a role belongs to an input.
 */
export type ReferenceRole = 'sheet' | 'photo' | 'plate' | 'support' | 'layout-guide';

/** The role enum's members, in declaration order, for runtime validation. */
export const REFERENCE_ROLES = [
  'sheet',
  'photo',
  'plate',
  'support',
  'layout-guide',
] as const satisfies readonly ReferenceRole[];

/**
 * What a single provider attempt resulted in (contract §8, `Attempt`). Four
 * ways only: an attempt is something the provider actually tried, and a cache
 * hit is by definition not attempted.
 */
export type AttemptOutcome = 'ok' | 'refused' | 'rate-limited' | 'error';

/**
 * What a manifest record records (contract §6). The four attempt outcomes plus
 * `cached`, which is written for a cell resolved from the object store with
 * `attempts: 0` and no call made.
 *
 * `AttemptOutcome` is a strict subset, so an attempt outcome is always a valid
 * manifest outcome and never the other way round.
 */
export type Outcome = AttemptOutcome | 'cached';

/** How an endpoint behaves when a request exceeds its reference cap. */
export type Truncation = 'reject' | 'keeps-first' | 'keeps-last' | 'unknown';

/** What an endpoint produces. */
export type Modality = 'image' | 'video';

/** The filename extension, and the key into contract §5's magic-byte table. */
export type OutputExt = 'png' | 'jpg';

/**
 * The vendor's `output_format` enum value, pinned on every request. It differs
 * from `OutputExt` for JPEG (`jpeg` vs `jpg`), which is why they are two fields.
 */
export type OutputFormat = 'png' | 'jpeg';

/**
 * One endpoint's durable, hand-maintained description (contract §8). The table
 * of these is the tool's durable asset: caps, truncation sides and billing
 * shapes all differ per vendor.
 */
export interface EndpointDescriptor {
  /** The fal endpoint id, e.g. `openai/gpt-image-2/edit`. */
  id: string;
  /** The published reference cap, or `'unknown'` when the vendor publishes none. */
  referenceCap: number | 'unknown';
  /** Why a cap is `'unknown'`, and what a study must check to override it. */
  capNote?: string;
  /**
   * The **vendor's** page carrying the decisive cap fact `capNote` reasons from
   * — BFL's own FLUX.2 reference, Google's own Gemini reference — as opposed to
   * `sourceUrl`, which cites fal. Present wherever a `capNote` is, so the most
   * contested field in the table is machine-checkable rather than prose-only.
   *
   * Contract §8's `EndpointDescriptor` block does not yet declare this field;
   * it is additive and optional, and §8 needs one further amendment to agree.
   */
  capSourceUrl?: string;
  /**
   * The request param carrying the reference URLs — `image_urls` on all five
   * candidates. A constant that happens to be uniform is still an exception
   * waiting to live in a hardcoded switch inside `fal.ts` (contract §8), so a
   * sixth candidate naming it differently is a table row, not a code change.
   */
  referenceParam: string;
  /** The request param pinning one output, or `null` where none is exposed. */
  outputCountParam: string | null;
  /** Recorded for provenance; drives no behaviour (an over-cap request never ships). */
  truncation: Truncation;
  supportsSeed: boolean;
  modality: Modality;
  outputExt: OutputExt;
  outputFormat: OutputFormat;
  /**
   * The only cost model. Takes the whole request because two candidates price
   * off request parameters rather than billed units alone. Returns `null` when
   * the cost cannot be computed from what is available.
   */
  price: (req: ProviderRequest, billableUnits: number | null) => number | null;
  /** What the values were read from, in prose. */
  source: string;
  /** The **vendor's** page — never a wiki anchor, which is rewritten in Phase 7. */
  sourceUrl: string;
  /** Per row, not shared: re-verifying one endpoint must not re-date the other four. */
  verifiedOn: IsoDate;
}

/** One resolved generation request, as it crosses the provider seam (contract §8). */
export interface ProviderRequest {
  descriptor: EndpointDescriptor;
  prompt: string;
  /** Uploaded reference URLs, ordered as sent. */
  referenceUrls: string[];
  params: Record<string, unknown>;
  /** The derived seed, or `null` for a `supportsSeed: false` descriptor. */
  seed: number | null;
}

/** One attempt against the provider — every attempt is returned, in order. */
export interface Attempt {
  outcome: AttemptOutcome;
  /** Present only when `outcome` is `ok`. */
  bytes: Uint8Array | null;
  /** The `x-fal-billable-units` header value — UNITS, not currency. */
  billableUnits: number | null;
  /** Wall-clock for this attempt alone. */
  ms: number;
  error: string | null;
}

/** Every attempt made for one request, in order — the last is the outcome. */
export interface ProviderResult {
  attempts: Attempt[];
}

/**
 * The `--max-calls` ceiling, owned by the runner and spent by the provider
 * (contract §8). Every generation request consumes one, retries included;
 * `upload()` consumes none.
 */
export interface CallBudget {
  /** A non-consuming check — the runner pre-checks before preparing a cell. */
  remaining: () => number;
  /** Consumes one; `false` once `--max-calls` is exhausted. */
  take: () => boolean;
}

/** The seam Phase 3's runner is tested against, faked in full. */
export interface Provider {
  upload: (bytes: Uint8Array, filename: string) => Promise<string>;
  submit: (req: ProviderRequest, budget: CallBudget) => Promise<ProviderResult>;
}
