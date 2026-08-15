/**
 * The package's **permanent type barrel** (contract.md §2). `package.json`
 * `exports` points here, and a study's `run.config.ts` imports `RunConfig` from
 * it by relative path — so this file is never deleted or renamed, or that
 * import stops resolving.
 *
 * The `main()` below is the **temporary** Phase 1 body: step 1.16 runs it as the
 * live-call entry point (`pnpm exec tsx src/index.ts` — see the note on
 * `main()` for why `tsx` and not Node's type stripping).
 * **Phase 2 step 2.8 replaces that body with the `RunConfig` re-export.** The
 * exports above it stay.
 */
export * from './types.js';
export * from './errors.js';
export { loadFalKey, envFileCandidates } from './env.js';
export type { LoadFalKeyOptions } from './env.js';

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { isMediaLabError } from './errors.js';
import { loadFalKey } from './env.js';
import { assertReferenceCap, requireDescriptor } from './endpoints.js';
import { ATTEMPT_CEILINGS, buildWirePayload, createFalProvider } from './fal.js';
import type { CallBudget, ProviderRequest } from './types.js';

/**
 * TEMPORARY (Phase 1, step 1.16) — the live-call entry point.
 *
 * `pnpm exec tsx src/index.ts --dry-run` resolves the descriptor, reads the
 * reference, checks the cap and prints the wire payload **without touching the
 * network**, so the one paid call is never spent discovering a typo. Without
 * the flag it uploads one reference, issues one queue request, and writes the
 * image, the recorded exchange and the header observations under `.live/`
 * (gitignored).
 *
 * `tsx`, not `node --experimental-strip-types`: this package's modules import
 * each other with the `.js` ESM specifiers TypeScript emits, and Node's type
 * stripping resolves those literally rather than rewriting them to `.ts`, so
 * the plan's `node --experimental-strip-types src/index.ts` form fails at the
 * first import with `ERR_MODULE_NOT_FOUND`. `tsx` is already a runtime
 * dependency (contract §2), and resolves them.
 *
 * The cheapest candidate settles the most: `fal-ai/flux-2/flash/edit` bills
 * $0.005 per megapixel of input *and* output with inputs resized to 1 MP, so
 * one 1 MP reference plus one 1 MP output is about $0.01 — and it is the one
 * cheap candidate with `supportsSeed: true`, so the seed path is exercised too.
 *
 * The `FAL_KEY` value is never read here, never printed, and never written to
 * any file this function produces.
 */
const LIVE_ENDPOINT = 'fal-ai/flux-2/flash/edit';

/** Bland by construction: a policy refusal would spend the budget for nothing. */
const LIVE_PROMPT = 'Make the overall colours slightly warmer. Keep everything else unchanged.';

const LIVE_PARAMS: Record<string, unknown> = { image_size: { width: 1024, height: 1024 } };

const LIVE_DIR = path.resolve(import.meta.dirname, '..', '.live');

/**
 * Contract §5 derives the seed from `requestKey`, which Phase 2 builds. Phase 1
 * has no key yet, so this stand-in applies the same derivation — the first four
 * bytes of a sha256, big-endian, as uint32, **with the high bit masked off** —
 * to the prompt text instead. It exercises the seed path; it is not the
 * contract's seed.
 *
 * The mask is contract §5's, and it is not tidiness: an unmasked derivation
 * exceeds `int32` maximum for roughly half of all keys, and the vendor folds it
 * silently. Step 1.16's live call sent `seed: 2520724266` and the result echoed
 * `373240619` — a difference of exactly `2**31 - 1`. Masking prevents the fold
 * rather than detecting it, and it is applied here so the defect is not copied
 * forward into Phase 2's real derivation.
 */
function standInSeed(text: string): number {
  return createHash('sha256').update(text, 'utf8').digest().readUInt32BE(0) & 0x7fffffff;
}

/**
 * A budget wide enough for the provider's own bounded ladder, and no wider.
 * Contract §1 states the per-cell maximum as the sum of the class ceilings, a
 * derived consequence rather than a declared belt — so it is summed here rather
 * than restated.
 */
const LIVE_BUDGET_CEILING = Object.values(ATTEMPT_CEILINGS).reduce((sum, n) => sum + n, 0);

function liveBudget(): CallBudget {
  let spent = 0;
  return {
    remaining: (): number => LIVE_BUDGET_CEILING - spent,
    take: (): boolean => {
      if (spent >= LIVE_BUDGET_CEILING) return false;
      spent += 1;
      return true;
    },
  };
}

/** One recorded response. Request headers are never recorded — they carry the key. */
interface ExchangeEntry {
  url: string;
  method: string;
  status: number;
  /** Presence and numeric value of `x-fal-billable-units` only — no other header. */
  billableUnitsHeader: string | null;
  body: unknown;
}

async function main(): Promise<void> {
  const credentials = loadFalKey();
  console.log('FAL_KEY resolved. No value is read, printed or logged.');

  const descriptor = requireDescriptor(LIVE_ENDPOINT);
  const referencePath = path.join(LIVE_DIR, 'reference.png');
  const referenceBytes = new Uint8Array(readFileSync(referencePath));

  assertReferenceCap({ descriptor, referenceCount: 1 });

  const dryRun = process.argv.includes('--dry-run');
  const request: ProviderRequest = {
    descriptor,
    prompt: LIVE_PROMPT,
    // A placeholder so the printed payload and the printed estimate carry the
    // one reference this call sends; the live request swaps in the CDN URL.
    referenceUrls: ['<upload pending>'],
    params: LIVE_PARAMS,
    seed: standInSeed(LIVE_PROMPT),
  };

  console.log(`endpoint          ${descriptor.id}`);
  console.log(`reference         ${referencePath} (${String(referenceBytes.byteLength)} bytes)`);
  console.log(`cap               ${String(descriptor.referenceCap)}, sending 1`);
  console.log(
    `seed              ${String(request.seed)} (supportsSeed=${String(descriptor.supportsSeed)})`,
  );
  console.log(`outputExt/Format  ${descriptor.outputExt} / ${descriptor.outputFormat}`);
  console.log(`estimate (no hdr) ${String(descriptor.price(request, null))} USD`);
  console.log(`wire payload      ${JSON.stringify(buildWirePayload(request))}`);

  if (dryRun) {
    console.log('\nDRY RUN — no network call was made.');
    return;
  }

  const exchange: ExchangeEntry[] = [];
  const baseFetch = globalThis.fetch;
  const recordingFetch = (async (...args: Parameters<typeof globalThis.fetch>) => {
    const [input, init] = args;
    const response = await baseFetch(...args);
    const url = typeof input === 'string' ? input : String(input);
    if (url.startsWith('https://queue.fal.run')) {
      const clone = response.clone();
      let body: unknown = null;
      try {
        body = await clone.json();
      } catch {
        body = null;
      }
      exchange.push({
        url,
        method: (init?.method ?? 'GET').toUpperCase(),
        status: response.status,
        billableUnitsHeader: response.headers.get('x-fal-billable-units'),
        body,
      });
    }
    return response;
  }) as typeof globalThis.fetch;

  const provider = createFalProvider({ credentials, fetchImpl: recordingFetch });

  const uploadStarted = Date.now();
  const referenceUrl = await provider.upload(referenceBytes, 'reference.png');
  const uploadMs = Date.now() - uploadStarted;
  console.log(`\nupload            ${String(uploadMs)} ms -> ${referenceUrl}`);

  const live: ProviderRequest = { ...request, referenceUrls: [referenceUrl] };
  const started = Date.now();
  const result = await provider.submit(live, liveBudget());
  const totalMs = Date.now() - started;

  const last = result.attempts.at(-1);
  console.log(`attempts          ${String(result.attempts.length)}`);
  console.log(`outcome           ${last?.outcome ?? '(no attempt)'}`);
  console.log(
    `generation ms     ${String(last?.ms ?? 0)} (submit→bytes), total ${String(totalMs)}`,
  );
  console.log(`billableUnits     ${String(last?.billableUnits ?? null)}`);
  console.log(`error             ${last?.error ?? 'none'}`);
  console.log(
    `priced            ${String(descriptor.price(live, last?.billableUnits ?? null))} USD`,
  );

  mkdirSync(LIVE_DIR, { recursive: true });
  writeFileSync(path.join(LIVE_DIR, 'exchange.json'), `${JSON.stringify(exchange, null, 2)}\n`);
  console.log('\nheader observations (x-fal-billable-units only):');
  for (const entry of exchange) {
    console.log(
      `  ${entry.method} ${entry.status} ${entry.url} -> ${String(entry.billableUnitsHeader)}`,
    );
  }

  if (last?.bytes != null) {
    const outputPath = path.join(LIVE_DIR, `output.${descriptor.outputExt}`);
    writeFileSync(outputPath, last.bytes);
    console.log(`\nimage             ${outputPath} (${String(last.bytes.byteLength)} bytes)`);
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (isMediaLabError(error)) {
      console.error(`${error.code}: ${error.message}`);
      process.exit(error.exitCode);
    }
    throw error;
  }
}
