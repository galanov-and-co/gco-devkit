import { fileURLToPath } from 'node:url';

// The core, as this package's tests load it: its sources, not the `dist/` its `exports` name. A test here reaches
// the core's internals by path (`../agent/src`, `../agent/tests`), and the harness reaches the core by name; both
// must be one module instance, or an `AgentError` thrown by one is no `AgentError` to the other. What a host
// resolves, the built core beside the built harness, is tests/integration/packed.integration.test.ts's.
const core = (file: string): string =>
  fileURLToPath(new URL(`../agent/src/${file}`, import.meta.url));

export const coreAlias = [
  { find: /^@galanov-and-co\/agent\/harness\/edge$/, replacement: core('harnesses/kit.edge.ts') },
  { find: /^@galanov-and-co\/agent\/harness$/, replacement: core('harnesses/kit.ts') },
  { find: /^@galanov-and-co\/agent\/edge$/, replacement: core('edge.ts') },
  { find: /^@galanov-and-co\/agent$/, replacement: core('server.ts') },
];

/** Where this package's recordings are, for the core's test modules that read and write them (its tests/contract/record.ts). */
export const recordingsEnv = {
  AGENT_RECORDINGS_DIR: fileURLToPath(new URL('./tests/contract/recordings', import.meta.url)),
};
