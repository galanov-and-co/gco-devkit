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
 * derivation, the object cache, and Phase 3's two artefact readers: `output.ts`
 * (the manifest — §6 makes `readManifest()` "the only parser", and its record
 * shape is what anything reading a study reads) and `grades.ts` (§7's
 * `grades.jsonl`) — plus Phase 4's `sheet.ts`, the review surface's emitter.
 *
 * `sheet.ts` writes files, which is why its inclusion needs a reason rather
 * than an assumption: so does `output.ts`, and the exclusions below are about
 * the **static graph**, not about purity. It reads a run through
 * `readManifest()`, writes only into `out/<runId>/`, spends nothing, and its
 * static imports are `node:` builtins and this package's own pure modules — the
 * same test that asserts the barrel's graph covers it.
 *
 * It deliberately does **not** re-export the four modules that *act*:
 *
 * - `fal.ts` — the provider is the one module that talks to a vendor, and a
 *   study importing a type should not be able to reach a network client through
 *   the package's front door. Phase 3's CLI imports `./fal.js` directly.
 * - `run.ts` — the runner statically imports `./fal.js` for the attempt
 *   ceilings, so re-exporting it puts the vendor module in every consumer's
 *   static graph by the back door, defeating the exclusion above. It also
 *   reaches `node:child_process` to read the study's git sha. It is the thing
 *   that spends money, not a shape a config author needs a name for.
 * - `cli.ts` — a `bin` entry point, not a library module. It carries a shebang,
 *   a top-level `if (isProcessEntry())` guard that runs on import, and static
 *   imports of `./run.js`, `./fal.js` and `./git.js`. Putting a process entry
 *   point on a type barrel would make `import type { RunConfig }` evaluate argv.
 * - `git.ts` — contract §11's helpers. `keep` **writes a commit** and `drop`
 *   additionally **discards working-tree state**, both against the live product
 *   repository the study sits in; they also reach `node:child_process` to spawn
 *   git. A study's `run.config.ts` imports a *type* from this barrel, and
 *   nothing about that should put `keep`, `drop` and `log` one autocomplete away
 *   from a config author. The exclusion test below names one of them, so an
 *   `export * from './git.js'` fails a case rather than contradicting this
 *   paragraph.
 *
 * Nothing here pulls a third-party package into a consumer's graph. `config.ts`
 * reaches `tsx` through a dynamic `import()` inside `loadRunConfig`, and
 * `fal.ts` — which is not re-exported at all — reaches `@fal-ai/client` the
 * same way, so the barrel's static graph is `node:` builtins only. A test over
 * the built output asserts it, rather than leaving the claim to this comment,
 * and it is the test that decides the three exclusions above: an inclusion that
 * drags `./fal.js` into the graph fails it.
 */
export * from './types.js';
export * from './errors.js';
export * from './endpoints.js';
export * from './env.js';
export * from './config.js';
export * from './key.js';
export * from './cache.js';
export * from './output.js';
export * from './grades.js';
export * from './sheet.js';
