// Pi's declaration, as pure data (D28): what the harness supports, read by the declarations index and the
// registries. The adapter itself is its own package's, @galanov-and-co/agent-pi.
import type { HarnessDeclaration } from '../contracts.js';

export const pi = {
  id: 'pi',
  builds: ['server', 'edge'],
  needs: 'Node',
  auth: ['apiKey'],
  textProtocols: ['openai-chat'],
  toolLevels: ['read', 'all'],
  tools: {
    read: { server: ['read'], edge: ['read'] },
    // A Worker has no shell: the edge build's `all` level is the three file tools (the harness package’s env-edge.ts).
    all: { server: ['read', 'write', 'edit', 'bash'], edge: ['read', 'write', 'edit'] },
  },
  // Pi's own background work is the threshold compaction of its background band, which the adapter turns off
  // (the harness package’s adapter.ts). `bash` takes a command and a timeout, and awaits the command: what is left of it is the server
  // build's gap. The edge build has no `bash`, so no process to outlive anything; its gaps are the missing shell and
  // the Worker's file system, which each request gets empty and loses at its end, and which keeps no modification
  // time (that env-edge.ts sets one on each write it makes; `pi-durable` `dist/tools/read.js` l.56-58 is what reads it).
  // It also reads a path as a file URL, so the environment stores some names escaped (runtime-names.ts).
  knownGaps: [
    'the `read` level has no search tool',
    'the `read` tool refuses an image file (`unsupported_image`)',
    'server build: a process a command detaches itself (`nohup … &`, `setsid`) outlives the turn and `close()`',
    'edge build: the `all` level has no `bash`, so nothing runs a command',
    'edge build: files are the Worker request’s own temporary ones, gone when the request ends',
    'edge build: a file the Worker’s own code rewrites to the same size during a `read` is not seen as changed: the runtime keeps no modification time, and only the tools’ own writes set one',
    'edge build: a file whose name holds a backslash, a tab, a line break, a space or control character at its end, or a percent escape other than the upper-hex ones the runtime keeps (`%00`, `%2F`, and a byte that is part of no whole UTF-8 character, `%80`), is given to the runtime under another spelling, so the Worker’s own code does not reach it with the name the tools were given',
  ],
  midTurnInput: true,
  // A resolved submit is durably admitted, steered or queued, so every steer is reported accepted (D4).
  steerRefusal: false,
  structuredOutput: true,
  workspace: false,
  mcp: false,
  env: [],
} as const satisfies HarnessDeclaration;
