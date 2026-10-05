// The server host's defaults for an agent: the run folder's root, `os.tmpdir()` (D16).
import { tmpdir } from 'node:os';

import type { AgentInternals } from './agent.js';

export const serverInternals = (): AgentInternals => ({ tmpRoot: tmpdir() });
