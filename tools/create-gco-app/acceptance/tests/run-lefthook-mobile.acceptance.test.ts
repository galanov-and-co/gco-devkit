/**
 * run — the mobile lefthook hook protocol, on both entry points.
 *
 * The protocol, its hook table and the add-path trim live in
 * `run-lefthook.acceptance.shared.ts`; this file registers the mobile block of
 * it so the block runs, and is timed, on its own.
 */

import { describe } from 'vitest';
import { mobileHookProtocol } from './run-lefthook.acceptance.shared.js';

describe('run — mobile lefthook hook protocol [run]', () => {
  // The 4 mobile pre-commit hooks on BOTH entry points, so add-vs-create drift shows.
  mobileHookProtocol('create');
  mobileHookProtocol('add');
});
