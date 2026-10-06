// The server host's defaults for an agent: the run folder's root, `os.tmpdir()` (D16), and the file system it is
// written on, Node's own `node:fs` with every path given as it is. The server build runs on Node by its own
// declaration, so it asks the file system nothing about how a path is read (src/run-folder.ts).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import type { AgentInternals } from './agent.js';

export const serverInternals = (): AgentInternals => ({
  tmpRoot: tmpdir(),
  files: { mkdirSync, writeFileSync, readFileSync: (path) => readFileSync(path) },
});
