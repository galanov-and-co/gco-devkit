/// <reference types="uniwind/types" />

// Ambient Uniwind types: augments React Native component props with `className`
// (and the per-prop `*ClassName` variants) so `tsc` accepts utility-class
// styling. Committed and not edited — the analog of `expo-env.d.ts`.
//
// Uniwind ALSO auto-generates richer, class-name-aware typings on each Metro
// build at `src/uniwind-types.d.ts` (see metro.config.js `dtsFile`); that file
// is git-ignored. This reference keeps a fresh scaffold type-checking before
// Metro has ever run.
