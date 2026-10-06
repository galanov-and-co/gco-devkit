/**
 * The timeout of a test that walks every registry language (191) or bundles a Worker; Vitest's 5 s default failed
 * them under load. Measured when it was set (results.md "Step 7.10: the PR"): the workerd correctness suite at 3.9 s
 * alone and 5.5–6.1 s beside a concurrent build, the registry walk at 5.4 s and 7.5 s on CI, and 1.1–1.9 s on an idle
 * machine. Measured on gco-devkit#778: at 09d6087c the React Native plural fraction sweep, then one test, ran 79.4 s
 * on CI (run 37336757894) and failed on this timeout, which is why it is one test per cell; the registry walk in that
 * run took 8.2 s. At bf454e18 the slowest test on this constant took 4.4 s on CI (run 37339092920, the workerd
 * correctness suite) and the sweep's slowest 10.7 s locally beside a root quality:local run.
 *
 * Measured on gco-devkit#795, the same suite on two CI runners. On a hosted runner with 2 CPUs (one Vitest worker)
 * the React Native load-alone walk's `beforeAll` took about 13 s and its two reprint tests 13.4 s and 13.6 s. On a
 * fleet slot (job 112499784416, gco-runner-10-3) Vitest started three workers, because the slot reports its host's 4
 * CPUs while it shares them with three other slots: the files that took a second or more ran 4.0–7.6 times as long,
 * that `beforeAll` failed on the 60 s this constant then was, and the slowest test that finished under it took
 * 14.8 s. `vitest.config.ts` therefore runs one worker under `CI`, and 180 s is 13 times the slowest of the three
 * hosted figures: 1.7 times that figure at the worst ratio the fleet run showed with three workers.
 */
export const WALK_TIMEOUT_MS = 180_000;

/**
 * The timeout of the differential test's redraw, which walks the matcher's whole sweep (1,148,458 cases) on one
 * thread. Measured at 7054146a on a 10-core machine other work kept at a load average of 5–9: 21.2–24.5 s as the
 * only file (three runs), 25.6 s beside the React Native plural fraction sweep alone, 26.6 s in this package's suite
 * without that sweep and 31.6 s in the whole suite. Package gates between dd033c8c and 88ee61eb recorded 31.5–42.2 s,
 * and the root quality:local run at 88ee61eb, every package at once, 50.8 s. No one neighbour is the cause, so the
 * redraw had its own constant of 180 s, 3.5× the slowest of those. On a CI fleet slot running three Vitest workers
 * (job 112499784416, see `WALK_TIMEOUT_MS`) it took 108.6 s against 26.3 s on a hosted runner: 360 s is 3.3× that.
 */
export const REDRAW_TIMEOUT_MS = 360_000;
