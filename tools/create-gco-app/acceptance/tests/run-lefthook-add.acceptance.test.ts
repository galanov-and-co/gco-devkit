/**
 * run — the lefthook hook protocol on a `add`-built full-stack scaffold.
 *
 * The protocol, its hook table and the add-path trim live in
 * `run-lefthook.acceptance.shared.ts`; this file registers one entry point of
 * it so the block runs, and is timed, on its own.
 */

import { describe } from 'vitest';
import { hookProtocol } from './run-lefthook.acceptance.shared.js';

describe('run — lefthook hook protocol [run]', () => {
  // the protocol runs on BOTH entry points (so `add` and `create` cannot drift); this is the `add` one.
  hookProtocol('add');
});
