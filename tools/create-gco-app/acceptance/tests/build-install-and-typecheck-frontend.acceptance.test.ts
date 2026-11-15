/**
 * build — install + typecheck, the `frontend` family: every frontend's `lint:tsc`.
 *
 * The checks, their no-op proofs and their mutations live in
 * `build-install-and-typecheck.acceptance.shared.ts`.
 */

import { registerBuildChecks } from './build-install-and-typecheck.acceptance.shared.js';

registerBuildChecks('frontend');
