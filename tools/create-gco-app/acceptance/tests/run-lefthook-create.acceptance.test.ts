/**
 * run — the lefthook hook protocol on a `create`-built full-stack scaffold.
 *
 * The protocol, its hook table and the add-path trim live in
 * `run-lefthook.acceptance.shared.ts`; this file registers one entry point of
 * it so the block runs, and is timed, on its own.
 */

import { describe } from 'vitest';
import { hookProtocol } from './run-lefthook.acceptance.shared.js';

describe('run — lefthook hook protocol [run]', () => {
  // The protocol runs on BOTH entry points, so the add and create hook sets cannot drift; this is the `create` one.
  hookProtocol('create');
});
