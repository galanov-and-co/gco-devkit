// The recordings' scrubber (D3): every recording passes through `scrubCapture` before it is written, and
// `findCaptureResidue` must then find nothing. Each class is a pattern on string values, or a field name whose value is
// replaced. `scrub` and `findResidue` hold no machine's names, so a replay and the committed-file check give the same
// answer on any machine; the capture adds the recording session, and refuses its host and user as words.

import { realpathSync } from 'node:fs';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join, resolve, sep } from 'node:path';

export type SecretClass =
  | 'key'
  | 'bearer'
  | 'oauth'
  | 'authorization'
  | 'email'
  | 'account'
  | 'tmp'
  | 'home'
  | 'machine'
  | 'ciphertext'
  | 'version';

interface ValuePattern {
  readonly class: SecretClass;
  readonly pattern: RegExp;
  readonly replace: string;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Each path literally, with no trailing slash, ending at a segment's end. */
function pathPatterns(names: readonly string[]): RegExp[] {
  return [...new Set(names.map((name) => name.replace(/\/+$/, '')))].map(
    (name) => new RegExp(`${escape(name)}(?![^/\\s"'<>])`, 'g'),
  );
}

/**
 * A pattern for each temporary directory deeper than one segment, with no trailing slash, ending at a segment's end:
 * a root-level one (`/tmp`) names no user or machine, and every machine has it.
 */
export function tmpDirPatterns(names: readonly string[]): RegExp[] {
  return pathPatterns(names.filter((dir) => dir.split('/').filter(Boolean).length > 1));
}

const realpaths = (path: string): string[] => {
  try {
    return [path, realpathSync(path)];
  } catch {
    return [path];
  }
};

/** The agent package's root: the echo server's script and the cwd sit under it (D3). */
const PACKAGE_ROOT = resolve(import.meta.dirname, '../..');

/**
 * The checkout the packages sit in: Codex names folders in it, such as a writable root a project config grants (D3).
 */
const CHECKOUT_ROOT = resolve(PACKAGE_ROOT, '../..');

/**
 * The package roots a capture's paths sit under: the agent package's, and that of the harness package recording, which
 * names its recordings folder, `<root>/tests/contract/recordings`, in `AGENT_RECORDINGS_DIR` (its vitest.core.ts): a
 * session there runs in its own root (D3).
 */
export function packageRoots(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  const recordings = env['AGENT_RECORDINGS_DIR'];
  if (recordings === undefined) return [PACKAGE_ROOT];
  const folder = resolve(recordings);
  if (!folder.endsWith(`${sep}${join('tests', 'contract', 'recordings')}`)) {
    throw new Error(
      `AGENT_RECORDINGS_DIR names ${folder}, not a package's tests/contract/recordings: its root is unknown`,
    );
  }
  return [PACKAGE_ROOT, resolve(folder, '../../..')];
}

/**
 * Names too common to scrub as words: CI's and a container's accounts and hosts, and each placeholder's own word, which
 * a pattern on it would match again.
 */
const COMMON_NAMES = new Set([
  'admin',
  'ci',
  'email',
  'home',
  'host',
  'id',
  'key',
  'localhost',
  'machine',
  'node',
  'package',
  'pid',
  'root',
  'runner',
  'session',
  'tmp',
  'token',
  'ubuntu',
  'user',
  'version',
]);

/** The recording machine's names. */
export interface MachineNames {
  readonly host?: string;
  readonly user?: string;
  /** The Claude Code session the capture ran under: its scratch folders are named by it. */
  readonly session?: string;
}

/** This machine's names: its host name, its user's account name, and the Claude Code session id when one is set. */
export function machineNames(): MachineNames {
  let user: string | undefined;
  try {
    user = userInfo().username;
  } catch {
    user = undefined;
  }
  const session = process.env['CLAUDE_CODE_SESSION_ID'];
  return {
    host: hostname(),
    ...(user === undefined ? {} : { user }),
    ...(session === undefined ? {} : { session }),
  };
}

/**
 * A name as a word outside an identifier: not joined to a letter, digit, `_` or `-`, nor dotted to one, so on a host
 * named `echo` neither `mcp__echo__ping` nor `echo.js` changes. `tail` may follow the name inside the match.
 */
const word = (name: string, tail = ''): RegExp =>
  new RegExp(`(?<![\\w-])(?<![\\w-]\\.)${escape(name)}${tail}(?![\\w-]|\\.\\w)`, 'gi');

const usable = (name: string | undefined): name is string =>
  name !== undefined && name.length >= 3 && !COMMON_NAMES.has(name.toLowerCase());

/** One of the recording machine's names a capture may not hold: its host or its user. */
export type MachineWord = 'host' | 'user';

/**
 * The recording machine's host name, with and without `.local`, and its user's account name, each as a word outside an
 * identifier (D3). A capture holding one is refused, not rewritten: a vendor word that happens to be a machine's name
 * (`"source": "vscode"` under the user `vscode`) rewritten to a placeholder replays green and silently wrong. A name
 * shorter than three characters, or in `COMMON_NAMES`, is skipped: as a word it would match ordinary text.
 */
export function machineWords(names: MachineNames): { class: MachineWord; pattern: RegExp }[] {
  const out: { class: MachineWord; pattern: RegExp }[] = [];
  const host = names.host?.replace(/\.local$/i, '');
  if (usable(host)) out.push({ class: 'host', pattern: word(host, '(?:\\.local)?') });
  if (usable(names.user)) out.push({ class: 'user', pattern: word(names.user) });
  return out;
}

/** The recording session's id, as its first eight hex digits or whole: rewritten at capture only (D3). */
export function sessionPatterns(names: MachineNames): ValuePattern[] {
  const session = names.session?.toLowerCase();
  if (session === undefined || !/^[0-9a-f]{8}(?:-[0-9a-f-]+)?$/.test(session)) return [];
  return [
    {
      class: 'machine',
      pattern: new RegExp(
        `(?<![0-9a-f])${session.slice(0, 8)}(?:${escape(session.slice(8))})?(?![0-9a-f])`,
        'gi',
      ),
      replace: '<session>',
    },
  ];
}

/** Every string in `value`, object keys included. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([name, inner]) => [name, ...strings(inner)]);
}

/** Which of the recording machine's names `value` holds as a word, by class, each once, in the order found. */
export function findMachineWords(
  value: unknown,
  names: MachineNames = machineNames(),
): MachineWord[] {
  const texts = [...strings(value)];
  return machineWords(names)
    .filter(({ pattern }) => texts.some((text) => text.search(pattern) >= 0))
    .map(({ class: kind }) => kind);
}

/** Why a capture holding the recording machine's names is refused, naming each class and never its value. */
export function machineWordRefusal(
  value: unknown,
  names: MachineNames = machineNames(),
): string | undefined {
  const found = findMachineWords(value, names);
  if (found.length === 0) return undefined;
  const what =
    found.length === 1 ? `${found[0]!} name is a word` : `${found.join(' and ')} names are words`;
  return `this machine’s ${what} in the capture: re-record on a machine whose names match nothing recorded`;
}

/** What a vendor's encrypted reasoning is replaced by. */
export const ENCRYPTED = '<encrypted>';

/** Patterns on any string, in the order they are applied. Each placeholder matches none of them. */
const VALUE_PATTERNS: readonly ValuePattern[] = [
  // A vendor's encrypted reasoning (OpenRouter's `reasoning.encrypted` item: a Fernet token and its routing suffix):
  // a ciphertext only the vendor reads, which a replay never does, and in which a secret scanner reads a key by
  // chance.
  {
    class: 'ciphertext',
    pattern: /\bgAAAAA[A-Za-z0-9_-]{60,}={0,2}(?:\.[A-Za-z0-9_-]+={0,2})?/g,
    replace: ENCRYPTED,
  },
  // fal: `Key <key id>:<secret>`.
  { class: 'key', pattern: /\bKey [0-9a-f-]{36}:[0-9a-f]{16,}/gi, replace: 'Key <key>' },
  // Anthropic first: its keys and OAuth tokens start `sk-ant-`.
  { class: 'key', pattern: /\bsk-ant-[A-Za-z0-9_-]+/g, replace: '<key>' },
  { class: 'key', pattern: /\bsk-[A-Za-z0-9_-]{16,}/g, replace: '<key>' },
  { class: 'bearer', pattern: /\bBearer [A-Za-z0-9._~+/=-]+/g, replace: 'Bearer <token>' },
  // A JWT, the shape of OAuth access and id tokens.
  {
    class: 'oauth',
    pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    replace: '<token>',
  },
  {
    class: 'email',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    replace: '<email>',
  },
  // Codex's `initialize` user agent names the OS version: before a host named like the OS (`Mac`) can take its word.
  {
    class: 'machine',
    pattern: /\((Mac OS|macOS|Linux|Windows NT|Windows) \d[^;)]*;/g,
    replace: '($1 <version>;',
  },
  // Codex's `initialize` user agent ends with the client it was given, this package's name and own version, which
  // moves at every release as `clientInfo.version` does.
  {
    class: 'version',
    pattern: /\(@galanov-and-co\/agent; (?!<version>\))[^;)]+\)/g,
    replace: '(@galanov-and-co/agent; <version>)',
  },
  // The node that runs the tests, the package roots and the checkout they sit in, before the temporary and home
  // folders any may sit under: the echo MCP server's command and script, so a replay compares them on any machine (D3).
  ...pathPatterns(realpaths(process.execPath)).map((pattern) => ({
    class: 'machine' as const,
    pattern,
    replace: '<node>',
  })),
  ...pathPatterns(packageRoots().flatMap(realpaths)).map((pattern) => ({
    class: 'machine' as const,
    pattern,
    replace: '<package>',
  })),
  ...pathPatterns(realpaths(CHECKOUT_ROOT)).map((pattern) => ({
    class: 'machine' as const,
    pattern,
    replace: '<checkout>',
  })),
  // This machine's temporary directory, as `os.tmpdir()` and as its real path name it.
  // macOS's per-user TMPDIR, under `/var/folders` or, as its real path, `/private/var/folders`.
  {
    class: 'tmp',
    pattern: /(?:\/private)?\/var\/folders\/[^/\s"'<>]+\/[^/\s"'<>]+\/T(?![^/\s"'<>])/g,
    replace: '<tmp>',
  },
  ...tmpDirPatterns([tmpdir(), realpathSync(tmpdir())]).map((pattern) => ({
    class: 'tmp' as const,
    pattern,
    replace: '<tmp>',
  })),
  // Any path under `/tmp` or `/private/tmp` not inside a deeper folder (`/var/tmp`), whole: a per-user scratch folder
  // there (`/tmp/claude-501/…`) names the user and the session in its later segments. Its slashes JSON-escaped first.
  {
    class: 'tmp',
    pattern: /(?<![A-Za-z0-9])(?:\\\/private)?\\\/tmp(?:\\\/[^/\\\s"'`,;)<>]+)+(?:\\\/)?/g,
    replace: '<tmp>',
  },
  {
    class: 'tmp',
    pattern: /(?<![A-Za-z0-9])(?:\/private)?\/tmp(?:\/[^/\s"'`,;)<>]+)+\/?/g,
    replace: '<tmp>',
  },
  // The same folder as Claude names a projects folder: each non-alphanumeric of the path as '-'.
  {
    class: 'tmp',
    pattern: /(?<![A-Za-z0-9])-(?:private-)?tmp-claude-\d+(?:-[A-Za-z0-9._]+)*/g,
    replace: '-<tmp>',
  },
  { class: 'home', pattern: /(?:\/Users|\/home)\/[^/\s"'<>]+/g, replace: '<home>' },
  // The same path as Claude names its projects folder: each non-alphanumeric of the cwd as '-'.
  { class: 'home', pattern: /(?<![A-Za-z0-9])-(?:Users|home)-[A-Za-z0-9]+/g, replace: '-<home>' },
  // Claude's init names its messaging socket by the process id.
  { class: 'machine', pattern: /(?<=\/)\d+(?=\.sock\b)/g, replace: '<pid>' },
];

interface FieldPattern extends ValuePattern {
  /** Replaced only in an object that also has a field so named. */
  readonly beside?: RegExp;
  /** Replaced only in an object that is the value of a field so named. */
  readonly under?: RegExp;
  /** Replaced only in an object whose `name` is this string. */
  readonly named?: string;
}

/** The name the package gives itself as a client: `clientInfo.name` in Codex's `initialize` request. */
const CLIENT = '@galanov-and-co/agent';

/** What the package's own version is replaced by. */
export const VERSION = '<version>';

/** Field names whose string value is replaced whole. */
const FIELD_PATTERNS: readonly FieldPattern[] = [
  {
    class: 'authorization',
    pattern: /^(?:authorization|proxy-authorization|x-api-key|api[-_]?key|cookie|set-cookie)$/i,
    replace: '<redacted>',
  },
  {
    class: 'account',
    // Codex's `chatgptAccountId` as well (`account/read`, D3).
    pattern: /^(?:chatgpt[-_]?)?(?:account|user|org|organization)[-_]?(?:id|uuid)$/i,
    replace: '<id>',
  },
  // Codex's `remoteControl/status/changed` names the installation, and the host as `serverName`: an MCP elicitation's
  // `serverName` is the server's, beside no installation.
  { class: 'machine', pattern: /^installation[-_]?id$/i, replace: '<id>' },
  {
    class: 'machine',
    pattern: /^server[-_]?name$/i,
    beside: /^installation[-_]?id$/i,
    replace: '<host>',
  },
  { class: 'machine', pattern: /^(?:host|computer|machine)[-_]?name$/i, replace: '<host>' },
  // The package's own version, which Codex's `initialize` request sends as `clientInfo.version`: it changes at every
  // release, and a recording is not made again then. No secret; the replay compares the placeholder on both sides.
  // Another client's version, a vendor's MCP `initialize` for one, is what was recorded and is kept.
  {
    class: 'version',
    pattern: /^version$/,
    under: /^clientInfo$/,
    named: CLIENT,
    replace: VERSION,
  },
];

/** The field pattern for `name` in the object `holder` that is the value of the field `parent`, if any. */
function fieldFor(
  name: string,
  holder: Readonly<Record<string, unknown>>,
  parent: string | undefined,
): FieldPattern | undefined {
  const names = Object.keys(holder);
  return FIELD_PATTERNS.find(
    (f) =>
      f.pattern.test(name) &&
      (f.beside === undefined || names.some((n) => f.beside!.test(n))) &&
      (f.under === undefined || (parent !== undefined && f.under.test(parent))) &&
      (f.named === undefined || holder['name'] === f.named),
  );
}

const PLACEHOLDERS = new Set(FIELD_PATTERNS.map((field) => field.replace));

function scrubString(text: string, patterns: readonly ValuePattern[]): string {
  return patterns.reduce((out, { pattern, replace }) => out.replace(pattern, replace), text);
}

/** A deep copy of `value` with every secret class replaced. Object keys are scrubbed as strings. No machine's names. */
export function scrub<T>(value: T): T {
  return scrubValue(value, VALUE_PATTERNS) as T;
}

/** `scrub`, then the recording session: for what a capture writes. Its host and user are refused, not rewritten. */
export function scrubCapture<T>(value: T, names: MachineNames = machineNames()): T {
  return scrubValue(value, [...VALUE_PATTERNS, ...sessionPatterns(names)]) as T;
}

/** `parent` is the field `value` is the value of: undefined at the top and for an array's items. */
function scrubValue(value: unknown, patterns: readonly ValuePattern[], parent?: string): unknown {
  if (typeof value === 'string') return scrubString(value, patterns);
  if (Array.isArray(value)) return value.map((inner) => scrubValue(inner, patterns));
  if (typeof value !== 'object' || value === null) return value;
  const holder = value as Readonly<Record<string, unknown>>;
  return Object.fromEntries(
    Object.entries(holder).map(([name, inner]) => {
      const field = fieldFor(name, holder, parent);
      const scrubbed =
        field && typeof inner === 'string' ? field.replace : scrubValue(inner, patterns, name);
      return [scrubString(name, patterns), scrubbed];
    }),
  );
}

export interface Residue {
  /** A JSONPath-like location, `$.a.b[0]`; for a secret in an object key, the object's path. */
  readonly path: string;
  readonly class: SecretClass;
}

/** Every secret `scrub` would replace, by path and class. Empty means the value is safe to commit, on any machine. */
export function findResidue(value: unknown): Residue[] {
  return residue(value, { path: '$' }, VALUE_PATTERNS);
}

/** Every secret `scrubCapture` would replace: what a capture checks before it writes. */
export function findCaptureResidue(
  value: unknown,
  names: MachineNames = machineNames(),
): Residue[] {
  return residue(value, { path: '$' }, [...VALUE_PATTERNS, ...sessionPatterns(names)]);
}

/** `at.parent` is the field `value` is the value of: undefined at the top and for an array's items. */
function residue(
  value: unknown,
  at: { readonly path: string; readonly parent?: string },
  patterns: readonly ValuePattern[],
): Residue[] {
  const { path, parent } = at;
  if (typeof value === 'string') return stringResidue(value, path, patterns);
  if (Array.isArray(value)) {
    return value.flatMap((inner, i) => residue(inner, { path: `${path}[${i}]` }, patterns));
  }
  if (typeof value !== 'object' || value === null) return [];
  const holder = value as Readonly<Record<string, unknown>>;
  return Object.entries(holder).flatMap(([name, inner]) => {
    const found = stringResidue(name, path, patterns);
    const field = fieldFor(name, holder, parent);
    if (field && typeof inner === 'string' && !PLACEHOLDERS.has(inner)) {
      return [...found, { path: `${path}.${name}`, class: field.class }];
    }
    return [...found, ...residue(inner, { path: `${path}.${name}`, parent: name }, patterns)];
  });
}

function stringResidue(text: string, path: string, patterns: readonly ValuePattern[]): Residue[] {
  const seen = new Set<SecretClass>();
  for (const { class: kind, pattern } of patterns) {
    if (new RegExp(pattern.source, pattern.flags.replace('g', '')).test(text)) seen.add(kind);
  }
  return [...seen].map((kind) => ({ path, class: kind }));
}

/**
 * A Codex `config/read` answer reduced to the one field the adapter reads, its MCP server names (D11). The whole
 * answer is the machine's merged config: project paths, notify programs, server commands and their env.
 */
export function minimiseConfigRead(answer: unknown): {
  config: { mcp_servers: Record<string, object> };
} {
  const servers = (answer as { config?: { mcp_servers?: unknown } } | undefined)?.config
    ?.mcp_servers;
  const names = typeof servers === 'object' && servers !== null ? Object.keys(servers) : [];
  return { config: { mcp_servers: Object.fromEntries(names.map((name) => [name, {}])) } };
}

/**
 * Stable placeholders for the machine's MCP server names (D3, D11), one map per recording: each name a `config/read`
 * answer lists becomes `server-<n>`, numbered in sorted order as first learnt, wherever it is an object key or a
 * whole string. The agent's own servers, which no `config/read` answer lists, keep their names.
 */
export class ServerNames {
  private readonly names = new Map<string, string>();

  learn(names: readonly string[]): void {
    for (const name of [...names].sort()) {
      if (!this.names.has(name)) this.names.set(name, `server-${String(this.names.size + 1)}`);
    }
  }

  apply<T>(value: T): T {
    return this.replace(value) as T;
  }

  reset(): void {
    this.names.clear();
  }

  private replace(value: unknown): unknown {
    if (typeof value === 'string') return this.names.get(value) ?? value;
    if (Array.isArray(value)) return value.map((inner) => this.replace(inner));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, inner]) => [
        this.names.get(name) ?? name,
        this.replace(inner),
      ]),
    );
  }
}
