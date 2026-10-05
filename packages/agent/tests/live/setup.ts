// The live tier's setup, run in every live file before its cases: the decoy credentials, one event log directory
// per live run, the wrapped `fetch` the API-key adapters take from Phase 6, and, when the file ends, the removal of
// the transcripts its sessions kept and its temp dirs.
import { mkdirSync } from 'node:fs';
import { afterAll } from 'vitest';

import { removeResidue } from './residue.js';

/** Every credential variable a vendor might read; each is set to `decoy-<name>`, so a run that used one fails. */
export const DECOYS = [
  'FAL_KEY',
  'OPENROUTER_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CODEX_ACCESS_TOKEN',
  'OPENAI_API_KEY',
] as const;

export const decoyOf = (name: string): string => `decoy-${name}`;

for (const name of DECOYS) process.env[name] = decoyOf(name);

/** The live run's one event log directory, `<os.tmpdir()>/agent-live-events-XXXXXX` (`mkdtemp`), printed by the config. */
export const liveEventLogDir: string = (() => {
  const dir = process.env['AGENT_LIVE_EVENT_LOG_DIR'];
  if (dir === undefined || dir === '')
    throw new Error(
      'AGENT_LIVE_EVENT_LOG_DIR is unset: run the live tier through vitest.live.config.ts',
    );
  mkdirSync(dir, { recursive: true });
  return dir;
})();

/** The requests the wrapped `fetch` saw, so a case can assert none carried a decoy. */
export const fetched: { url: string; decoy: boolean }[] = [];

/** `globalThis.fetch`, refusing any request whose URL or headers carry a decoy value. */
export const liveFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const values = [request.url, ...[...request.headers.values()]];
  const decoy = DECOYS.some((name) => values.some((value) => value.includes(decoyOf(name))));
  fetched.push({ url: request.url, decoy });
  if (decoy) throw new Error(`a decoy credential reached a request to ${request.url}`);
  return fetch(request);
};

afterAll(() => {
  const removed = removeResidue();
  console.log(
    `live residue removed: ${String(removed.transcripts)} transcripts, ${String(removed.rollouts)} rollouts, ${String(removed.dirs)} temp dirs`,
  );
});
