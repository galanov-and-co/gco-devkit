/**
 * The package's **permanent type barrel** (contract.md §2). `package.json`
 * `exports` points here, and a study's `run.config.ts` imports `RunConfig` from
 * it by relative path —
 * `import type { RunConfig } from '../../../gco-devkit/tools/media-lab/dist/index.js'` —
 * so this file is never deleted or renamed, or that import stops resolving.
 *
 * Phase 1 gave it a temporary body: the step 1.16 live-call entry point. Step
 * 1.16 is done and its findings are recorded in the plan's `measurements.md`,
 * so step 2.8 replaces that body with the barrel rather than moving it
 * elsewhere — nothing imported it, and the paid call it issued is not something
 * to keep one keystroke away.
 *
 * **What is re-exported and what is not.** The barrel carries the pure
 * modules — the types and the role enum (contract §2's minimum), the error
 * vocabulary, the endpoint descriptors, the config shapes and loader, the key
 * derivation and the object cache. It deliberately does **not** re-export
 * `fal.ts`: the provider is the one module that talks to a vendor, and a study
 * importing a type should not be able to reach a network client through the
 * package's front door. Phase 3's CLI imports `./fal.js` directly.
 *
 * Nothing here pulls a third-party package into a consumer's graph. `config.ts`
 * reaches `tsx` through a dynamic `import()` inside `loadRunConfig`, and
 * `fal.ts` — which is not re-exported at all — reaches `@fal-ai/client` the
 * same way, so the barrel's static graph is `node:` builtins only. A test over
 * the built output asserts it, rather than leaving the claim to this comment.
 */
export * from './types.js';
export * from './errors.js';
export * from './endpoints.js';
export * from './env.js';
export * from './config.js';
export * from './key.js';
export * from './cache.js';
