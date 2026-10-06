// Pi's declaration, as pure data (D28): what the harness supports, read by the declarations index and the
// registries. The adapter itself is in adapter.ts.
import type { HarnessDeclaration } from '../../contracts.js';

export const pi = {
  id: 'pi',
  builds: ['server'],
  needs: 'Node',
  auth: ['apiKey'],
  textProtocols: ['openai-chat'],
  toolLevels: ['read', 'all'],
  tools: {
    read: { server: ['read'] },
    all: { server: ['read', 'write', 'edit', 'bash'] },
  },
  // Pi's own background work is the threshold compaction of its background band, which the adapter turns off
  // (adapter.ts). `bash` takes a command and a timeout, and awaits the command: what is left is the last gap.
  knownGaps: [
    'the `read` level has no search tool',
    'the `read` tool refuses an image file (`unsupported_image`)',
    'a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
  ],
  midTurnInput: true,
  // A resolved submit is durably admitted, steered or queued, so every steer is reported accepted (D4).
  steerRefusal: false,
  structuredOutput: true,
  workspace: false,
  mcp: false,
  env: [],
} as const satisfies HarnessDeclaration;
