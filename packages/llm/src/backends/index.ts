// Internal barrel: `prompt.ts` dispatches by `args.provider` through this
// module rather than reaching into `./claude.js` / `./codex.js` directly,
// so a third vendor adds one more namespace import
// here and nothing else changes at the call site.
export * as claude from './claude.js';
export * as codex from './codex.js';
