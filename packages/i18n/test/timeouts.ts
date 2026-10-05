/**
 * The timeout of a test that walks every registry language (191) or bundles a Worker; Vitest's 5 s default failed
 * them under load. Measured when it was set (results.md "Step 7.10: the PR"): the workerd correctness suite at 3.9 s
 * alone and 5.5–6.1 s beside a concurrent build, the registry walk at 5.4 s and 7.5 s on CI, and 1.1–1.9 s on an idle
 * machine. Measured on gco-devkit#778: at 09d6087c the React Native plural fraction sweep, then one test, ran 79.4 s
 * on CI (run 37336757894) and failed on this timeout, which is why it is one test per cell; the registry walk in that
 * run took 8.2 s. At bf454e18 the slowest test on this constant took 4.4 s on CI (run 37339092920, the workerd
 * correctness suite) and the sweep's slowest 10.7 s locally beside a root quality:local run. The differential test's
 * redraw walks the matcher's whole sweep instead: 12.6–17.0 s on this machine, so 60 s is 3.5× its slowest.
 */
export const WALK_TIMEOUT_MS = 60_000;
