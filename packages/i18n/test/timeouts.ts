/**
 * The timeout of a test that walks every registry language (216) or bundles a Worker. Measured slowest: the workerd
 * correctness suite at 3.9 s alone and 5.5–6.1 s beside a concurrent build, the registry walk at 5.4 s and 7.5 s on
 * CI (results.md "Step 7.10: the PR"); on an idle machine these tests take 1.1–1.9 s. Vitest's 5 s default failed
 * them under load. 60 s is 8× the slowest measured run.
 */
export const WALK_TIMEOUT_MS = 60_000;
