/**
 * build — install + typecheck, the `e2e` family: the e2e workspace's `lint:tsc` on both shared scaffolds, the shared-scaffold smoke check and the check inventory.
 *
 * The checks, their no-op proofs and their mutations live in
 * `build-install-and-typecheck.acceptance.shared.ts`.
 */

import { registerBuildChecks } from './build-install-and-typecheck.acceptance.shared.js';

registerBuildChecks('e2e');
