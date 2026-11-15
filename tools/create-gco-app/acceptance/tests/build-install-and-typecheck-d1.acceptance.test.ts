/**
 * build — install + typecheck, the `d1` family: every D1 database's `build` (`tsc`) and `db:check`.
 *
 * The checks, their no-op proofs and their mutations live in
 * `build-install-and-typecheck.acceptance.shared.ts`.
 */

import { registerBuildChecks } from './build-install-and-typecheck.acceptance.shared.js';

registerBuildChecks('d1');
