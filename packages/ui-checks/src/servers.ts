/**
 * The ports of the two builds. Playwright's workers read this file again and inherit the first number, and each run gets
 * its own, so that two projects can be checked at once.
 */
const base = Number(
  (process.env['UI_CHECKS_PORT'] ??= String(20_000 + (process.pid % 10_000) * 2)),
);

export const BRANCH_PORT = base;
export const MAIN_PORT = base + 1;
