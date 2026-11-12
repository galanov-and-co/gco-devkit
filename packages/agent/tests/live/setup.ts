// The live tier's setup, run in every live file before its cases: the decoy credentials, one event log directory
// per live run, the logging `fetch` the API-key adapters take from Phase 6, and, when the file ends, the removal of
// the transcripts its sessions kept and its temp dirs.
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { afterAll } from 'vitest';

import { signalOf, withSignal } from '../fake/request-signal.js';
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

/**
 * What the OpenAI SDK under Pi would send from the host's environment: the organization, the project and custom
 * headers. Each holds its decoy value, so a request that carried one is refused like a decoy credential.
 */
export const HOST_DECOYS: Readonly<Record<string, string>> = {
  OPENAI_ORG_ID: decoyOf('OPENAI_ORG_ID'),
  OPENAI_PROJECT_ID: decoyOf('OPENAI_PROJECT_ID'),
  // One line a header: the four names the Pi adapter sends, each with a value of the host's, and one other.
  OPENAI_CUSTOM_HEADERS: [
    'Accept: text/',
    'Authorization: Bearer ',
    'Content-Type: text/',
    'x-session-id: ',
    'x-host-decoy: ',
  ]
    .map((line) => `${line}${decoyOf('OPENAI_CUSTOM_HEADERS')}`)
    .join('\n'),
};

for (const [name, value] of Object.entries(HOST_DECOYS)) process.env[name] = value;

/**
 * A host setting `pi-ai` would read into the chat body were the adapter to leave the cache retention unset: the
 * one value it acts on. `CACHE_FIELDS` matches what that value adds to a body.
 */
export const HOST_SETTINGS: Readonly<Record<string, string>> = { PI_CACHE_RETENTION: 'long' };
export const CACHE_FIELDS = /"prompt_cache_key"|"prompt_cache_retention"|"ttl"/;

for (const [name, value] of Object.entries(HOST_SETTINGS)) process.env[name] = value;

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

/** One request the wrapped `fetch` saw: never a credential, only its scheme and the hash of its value. */
export interface Fetched {
  readonly method: string;
  readonly url: string;
  readonly decoy: boolean;
  /** The `Authorization` header's scheme, and the SHA-256 of what follows it. */
  readonly scheme?: string;
  readonly hash?: string;
  /** The request's JSON body, or its text. */
  readonly body?: unknown;
  /** The names of the headers the request carried, never a value. */
  sent: string[];
  /** The response's status and headers, once it arrived (fal's result and pricing calls carry the billed units). */
  status?: number;
  headers?: Record<string, string>;
  /** The `cause.code` of a request that failed at the connection. */
  failed?: string;
}

/** The requests the wrapped `fetch` saw, so a case can assert none carried a decoy. */
export const fetched: Fetched[] = [];

/** The SHA-256 of a credential, as the log shows it. */
export const hashOf = (value: string): string => createHash('sha256').update(value).digest('hex');

function parsed(text: string): unknown {
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * `globalThis.fetch`, logging each request's method, URL, `Authorization` scheme and hashed value, with the
 * response's status and headers, and refusing any request whose URL or headers carry a decoy value.
 */
export const liveFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const values = [request.url, ...[...request.headers.values()]];
  const decoy = [...DECOYS, ...Object.keys(HOST_DECOYS)].some((name) =>
    values.some((value) => value.includes(decoyOf(name))),
  );
  const [scheme, ...rest] = (request.headers.get('authorization') ?? '').split(' ');
  const body = parsed(await request.clone().text());
  const entry: Fetched = {
    method: request.method,
    url: request.url,
    decoy,
    sent: [...request.headers.keys()].sort(),
    ...(scheme === undefined || scheme === '' ? {} : { scheme, hash: hashOf(rest.join(' ')) }),
    ...(body === undefined ? {} : { body }),
  };
  fetched.push(entry);
  if (decoy) throw new Error(`a decoy credential reached a request to ${request.url}`);
  try {
    const response = await fetch(request, withSignal(signalOf(input, init)));
    entry.status = response.status;
    entry.headers = Object.fromEntries(response.headers.entries());
    return response;
  } catch (error) {
    const code = ((error as Error).cause as { code?: unknown } | undefined)?.code;
    entry.failed = typeof code === 'string' ? code : (error as Error).name;
    throw error;
  }
};

afterAll(() => {
  const removed = removeResidue();
  console.log(
    `live residue removed: ${String(removed.transcripts)} transcripts, ${String(removed.rollouts)} rollouts, ${String(removed.dirs)} temp dirs`,
  );
});
