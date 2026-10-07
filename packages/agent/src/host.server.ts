// The server host's defaults for an agent: the run folder's root, `os.tmpdir()` (D16), the file system it is
// written on, Node's own `node:fs` with every path given as it is, and the folder a run's sessions work in, the
// process's own, which every server adapter starts its sessions in. The server build runs on Node by its own
// declaration, so it asks the file system nothing about how a path is read (src/run-folder.ts).
import { mkdirSync, promises, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import type { AgentInternals } from './agent.js';

export const serverInternals = (): AgentInternals => ({
  tmpRoot: tmpdir(),
  files: {
    mkdirSync,
    writeFileSync,
    realpathSync: (path) => realpathSync(path),
    statSync: (path) => statSync(path),
    readFile: (path, signal) => promises.readFile(path, { signal }),
  },
  workDir: () => process.cwd(),
});
