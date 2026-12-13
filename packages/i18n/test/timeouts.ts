/**
 * The timeout of a test that walks every registry language (191) or bundles a Worker; Vitest's 5 s default failed
 * them under load. Measured when it was set (results.md "Step 7.10: the PR"): the workerd correctness suite at 3.9 s
 * alone and 5.5–6.1 s beside a concurrent build, the registry walk at 5.4 s and 7.5 s on CI, and 1.1–1.9 s on an idle
 * machine. Measured on gco-devkit#778: at 09d6087c the React Native plural fraction sweep, then one test, ran 79.4 s
 * on CI (run 37336757894) and failed on this timeout, which is why it is one test per cell; the registry walk in that
 * run took 8.2 s. At bf454e18 the slowest test on this constant took 4.4 s on CI (run 37339092920, the workerd
 * correctness suite) and the sweep's slowest 10.7 s locally beside a root quality:local run.
 *
 * Measured on gco-devkit#795, the same suite in three CI jobs. On a hosted runner, which ran one Vitest worker, the
 * React Native load-alone walk's `beforeAll` took about 13.5 s and its two reprint tests 13.4 s and 13.6 s. On a
 * fleet slot (job 112499784416, gco-runner-10-3) Vitest started three workers, because the slot reports its host's 4
 * CPUs while it shares them with three other slots. The files that took 0.3 s or more on the hosted runner ran
 * 4.0–7.6 times as long there, the failed file aside, and the worst test on this constant 10.5 times (0.8 s to
 * 8.8 s); that `beforeAll` failed on the 60 s this constant then was, and the slowest test that finished under it
 * took 14.8 s. `vitest.config.ts` therefore runs one worker under `CI`. With one worker on a fleet slot (job
 * 112509210802, gco-runner-11-0) the `beforeAll` took about 19 s and the reprint tests 19.3 s and 19.0 s, inside
 * those 60 s: the one worker is what holds the suite there, and 180 s is margin. It is 13 times the slowest hosted
 * figure, and 1.25 times that figure at the worst per-test ratio (143 s).
 */
export const WALK_TIMEOUT_MS = 180_000;

/**
 * The timeout of the differential test's redraw, which walks the matcher's whole sweep (1,148,458 cases) on one
 * thread. Measured at 7054146a on a 10-core machine other work kept at a load average of 5–9: 21.2–24.5 s as the
 * only file (three runs), 25.6 s beside the React Native plural fraction sweep alone, 26.6 s in this package's suite
 * without that sweep and 31.6 s in the whole suite. Package gates between dd033c8c and 88ee61eb recorded 31.5–42.2 s,
 * and the root quality:local run at 88ee61eb, every package at once, 50.8 s. No one neighbour is the cause, so the
 * redraw had its own constant of 180 s, 3.5× the slowest of those. On a CI fleet slot running three Vitest workers
 * (job 112499784416, see `WALK_TIMEOUT_MS`) it took 108.6 s against 26.3 s on a hosted runner, and 44.9 s on a fleet
 * slot running one (job 112509210802). All three are inside 180 s: 360 s is margin, 3.3× the slowest.
 */
export const REDRAW_TIMEOUT_MS = 360_000;

/**
 * The timeout of a test that reads one or a few languages' FormatJS data from disk and registers it, on Vitest's 5 s
 * default until gco-devkit#1926. The six tests in `format-data/forced.integration.test.ts` on this constant (all but
 * the walk, which is on `WALK_TIMEOUT_MS`) took 13–86 ms each in file order over three local runs on an idle machine;
 * the chain check takes 20 ms as the first test in a fresh process (reading `tr`'s four sets 4 ms, registering them
 * 15 ms). On warm CI fleet slots the chain check stayed under Vitest's 300 ms slow-test report
 * and the file's other tests on this constant under 0.6 s. On a freshly started fleet box the chain check took 5.2 s
 * and failed, while the six tests before it ran 53–491 ms, faster than on the warm slots: a one-off stall of the box,
 * not the test's own work, and one that may land in any such test. 30 s is about 6 times that stall.
 */
export const FORMAT_DATA_TIMEOUT_MS = 30_000;
