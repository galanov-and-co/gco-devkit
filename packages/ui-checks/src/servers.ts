/**
 * The ports of the two builds. Playwright's workers read this file again and inherit the first number, and each run gets
 * its own, so that two projects can be checked at once. They stay below 32768, where Linux starts to hand out ports to
 * outgoing connections.
 */
const base = Number((process.env['UI_CHECKS_PORT'] ??= String(20_000 + (process.pid % 6_000) * 2)));

export const BRANCH_PORT = base;
export const MAIN_PORT = base + 1;
