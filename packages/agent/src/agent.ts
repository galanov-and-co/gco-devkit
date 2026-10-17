// createAgentFrom(registry, config): the agent and its checks (RFC §7, §7.1). Internal: the package entry binds it to
// a build's registry with the adapters a host passed in (src/built.ts). Every name in a message comes from the registry's declarations.

import type {
  Access,
  AuthMethod,
  BuiltinLevel,
  HarnessDeclaration,
  ImagePart,
  JsonSchema,
  McpServer,
  MediaAdapter,
  Medium,
  ProviderDeclaration,
  Registry,
  ToolingLevel,
} from './contracts.js';
import { defaults, RETRY_DELAYS_MS } from './declarations/defaults.js';
import { AgentError } from './errors.js';
import type { LogEvent, ModelChoice, RunStreamEvent } from './events.js';
import {
  heldFromId,
  jobFor,
  mediaJobs,
  metaOf,
  type ImageJob,
  type ImageOptions,
  type VideoJob,
  type VideoOptions,
} from './jobs.js';
import type { EventSink, LogFile, LogReplay } from './log.js';
import type { FolderFiles } from './run-folder.js';
import { startRun } from './run.js';
import type { ToolDefinition, ToolEntry } from './tools/presets.js';

/** The auth a harness takes for an auth method it declares. */
export type AuthFor<M> = M extends 'subscription'
  ? 'subscription'
  : M extends 'apiKey'
    ? { readonly provider: string; readonly apiKey: string }
    : never;

/** The `harnesses` field, derived from the declarations: each harness takes only the auth methods it declares. */
export type HarnessesConfig<H extends readonly HarnessDeclaration[]> = {
  readonly [D in H[number] as D['id']]?: { readonly auth: AuthFor<D['auth'][number]> };
};

export interface AgentConfig<
  H extends readonly HarnessDeclaration[] = readonly HarnessDeclaration[],
> {
  /** The only harnesses the agent may use, one access each (RFC §5). */
  readonly harnesses: HarnessesConfig<H>;
  readonly tools?: readonly ToolEntry[];
  /** Whether sessions at `full` take configuration from the workspace on disk (RFC §7.2). Default false. */
  readonly workspace?: boolean;
  readonly mcp?: Readonly<Record<string, McpServer>>;
  readonly eventLog?: readonly EventSink[];
  /** A run's step cap across its sessions (D27): a positive integer or `Infinity`. Default 200. */
  readonly maxSteps?: number;
}

/**
 * One part of a run's input: text, a picture as bytes or an `https:` link with an optional `detail` (P6), or a file
 * the core writes to the run folder (D16).
 */
export type InputPart =
  | { readonly type: 'text'; readonly text: string }
  | ImagePart
  | { readonly type: 'file'; readonly name: string; readonly data: Uint8Array };

export type RunInput = string | readonly InputPart[];

export interface RunOptions {
  readonly input: RunInput;
  /** A category, or an exact `{ harness, id, effort }` that skips the table (RFC §10). */
  readonly model: ModelChoice;
  /** JSON Schema for the final answer; text when absent (D12). */
  readonly output?: JsonSchema;
  /** Start a run under this id; absent, one is generated. */
  readonly runId?: string;
  /** The top session's tooling level (RFC §8). Default 'full'. */
  readonly tooling?: ToolingLevel;
}

/** A run: its stream of log events, text deltas and the final `done` or `error` (D8). */
export interface Run extends AsyncIterable<RunStreamEvent> {
  readonly runId: string;
  /**
   * Interrupts every active session and aborts our handlers' signal, waits up to `timeoutMs` (default 30 s) for the
   * harnesses to confirm, then kills what is left (RFC §14). It cancels no job: the run ends with its open jobs
   * open, for a continue or `get(id)` to collect. A stop while a done run waits for its jobs ends that wait
   * once `timeoutMs` passes, and the run still ends `done`. Resolves, never rejects, once the run has ended; its
   * final event is the last event of the run's stream.
   */
  stop(options?: { readonly timeoutMs?: number }): Promise<void>;
  /**
   * Kills every active session at once (RFC §14). Resolves, never rejects, once the run has ended; its final event
   * is the last event of the run's stream. A stop and a kill both wait for a job's submit in flight, a stop past its
   * `timeoutMs`, for `mediaFailMs` at most: a job the provider's submit returns is logged before the run ends.
   * Neither cancels a job.
   */
  kill(): Promise<void>;
}

/** A media kind's doors: start a job, resolving on the provider's acceptance, or find one by its id. */
export interface MediaDoor<O, J> {
  (options: O): Promise<J>;
  /** The job its id names, in any process. Synchronous, with no request; throws `invalid`. */
  get(id: string): J;
}

export interface Agent {
  run(options: RunOptions): Run;
  /**
   * Starts an image job on the provider of a declared harness that serves images, with no session, tools or agent
   * loop, and resolves the moment the provider accepted it. The package keeps no table of it and logs nothing.
   */
  image: MediaDoor<ImageOptions, ImageJob>;
  /** Video is designed and not built: both doors throw `invalid`, "video is not built". */
  video: MediaDoor<VideoOptions, VideoJob>;
}

/**
 * What a build's entry supplies: the run folder's root (D16) and the file system it is written on, which has no
 * default (src/run-folder.ts); for tests the random source for ties (RFC §10) and the retry schedule in place of
 * `RETRY_DELAYS_MS` (D29 S5).
 */
export interface AgentInternals {
  readonly files: FolderFiles;
  readonly random?: () => number;
  readonly retryDelaysMs?: readonly number[];
  readonly tmpRoot: string;
  /**
   * The folder a run's sessions work in, where the build's adapters start them all in one; a build without it
   * starts each run's sessions in the run's own folder.
   */
  readonly workDir?: () => string;
}

export interface HarnessEntry {
  readonly declaration: HarnessDeclaration;
  readonly access: Access;
  readonly method: AuthMethod;
}

/** An agent's settings once checked: what a run reads. */
export interface AgentSetup {
  readonly registry: Registry;
  readonly harnesses: ReadonlyMap<string, HarnessEntry>;
  readonly tools: readonly ToolDefinition[];
  readonly builtin: BuiltinLevel | null;
  readonly workspace: boolean;
  readonly mcp: Readonly<Record<string, McpServer>>;
  readonly logDir: string | undefined;
  /** The `eventLogDir` sink's check for a run's log; false without one. */
  readonly hasLog: (runId: string) => boolean;
  /** The `eventLogDir` sink's replay of a run's log, for a continue; undefined without one. */
  readonly replayLog: ((runId: string) => LogReplay) | undefined;
  /** The `eventLogDir` sink's file for a run; undefined without one. */
  readonly openLog: ((runId: string) => LogFile) | undefined;
  readonly callbacks: readonly ((event: LogEvent) => void)[];
  readonly maxSteps: number;
  readonly random: () => number;
  /** The delay before each retry, before jitter (D29 S5). */
  readonly retryDelaysMs: readonly number[];
  readonly tmpRoot: string;
  /** The file system the run folder is written on: the build's own. */
  readonly files: FolderFiles;
  /** The folder a run's sessions work in; undefined where it is the run's own folder. */
  readonly workDir: (() => string) | undefined;
  /** This agent's media adapters by provider id, each made once: its caches are the agent's (D17). */
  readonly media: ReadonlyMap<string, MediaAdapter>;
}

const METHOD_LABEL: Record<AuthMethod, string> = {
  subscription: 'subscription',
  apiKey: 'API key',
};
const METHOD_ARTICLE: Record<AuthMethod, string> = {
  subscription: 'a subscription',
  apiKey: 'an API key',
};

const invalid = (message: string): AgentError => new AgentError('invalid', message);

function knownList(ids: readonly string[]): string {
  return ids.length > 0 ? ids.join(', ') : 'none';
}

function checkAccess(
  declaration: HarnessDeclaration,
  auth: unknown,
  providers: readonly ProviderDeclaration[],
): { access: Access; method: AuthMethod } {
  const id = declaration.id;
  const method: AuthMethod | undefined =
    auth === 'subscription'
      ? 'subscription'
      : typeof auth === 'object' && auth !== null
        ? 'apiKey'
        : undefined;
  if (method === undefined)
    throw invalid(`${id}: auth must be 'subscription' or { provider, apiKey }`);
  if (!declaration.auth.includes(method)) {
    const accepted = declaration.auth.map((m) => METHOD_LABEL[m]).join(', ');
    throw invalid(`${id} does not accept ${METHOD_ARTICLE[method]}; it accepts: ${accepted}`);
  }
  if (method === 'subscription') return { access: { kind: 'subscription' }, method };
  const { provider, apiKey } = auth as { provider?: unknown; apiKey?: unknown };
  const found = providers.find((p) => p.id === provider);
  if (found === undefined) {
    throw invalid(
      `unknown provider '${String(provider)}': known providers are ${knownList(providers.map((p) => p.id))}`,
    );
  }
  if (!found.serves.includes('text') || found.text === null) {
    throw invalid(
      `provider '${found.id}' does not serve text, which ${id} needs; it serves: ${found.serves.join(', ')}`,
    );
  }
  if (!declaration.textProtocols.includes(found.text.protocol)) {
    throw invalid(
      `${id} cannot call provider '${found.id}', which speaks ${found.text.protocol}; ${id} calls: ${knownList(declaration.textProtocols)}`,
    );
  }
  if (typeof apiKey !== 'string' || apiKey === '')
    throw invalid(`${id}: apiKey must be a non-empty string`);
  return { access: { kind: 'apiKey', provider: found.id, apiKey, endpoint: found.text }, method };
}

/** The declared harnesses with their access, each checked against the registry (RFC §7.1). */
export function checkHarnesses(registry: Registry, config: AgentConfig): Map<string, HarnessEntry> {
  const entries = new Map<string, HarnessEntry>();
  const given = Object.entries(config.harnesses as Record<string, { auth?: unknown } | undefined>);
  for (const [id, value] of given) {
    if (value === undefined) continue;
    const declaration = registry.harnesses.find((d) => d.id === id);
    if (declaration === undefined) {
      throw invalid(
        `unknown harness '${id}': known harnesses are ${knownList(registry.harnesses.map((d) => d.id))}`,
      );
    }
    if (!declaration.builds.includes(registry.build)) {
      throw invalid(
        `${id} is not available in the ${registry.build} build: it needs ${declaration.needs}`,
      );
    }
    entries.set(id, { declaration, ...checkAccess(declaration, value.auth, registry.providers) });
  }
  if (entries.size === 0) throw invalid('createAgent needs at least one harness');
  return entries;
}

/** A set that `needs` a medium needs a declared harness on a provider serving it (RFC §7.1). */
function checkMedia(
  registry: Registry,
  harnesses: ReadonlyMap<string, HarnessEntry>,
  set: { readonly name: string; readonly needs: Medium },
): void {
  const { name, needs: medium } = set;
  const served = [...harnesses.values()].some(
    (entry) =>
      entry.access.kind === 'apiKey' &&
      registry.providers
        .find((p) => p.id === (entry.access as { provider: string }).provider)
        ?.serves.includes(medium),
  );
  if (served) return;
  const provider = registry.providers.find((p) => p.serves.includes(medium));
  const harness = registry.harnesses.find(
    (d) => d.auth.includes('apiKey') && d.builds.includes(registry.build),
  );
  const example = provider && harness ? `, such as ${harness.id} on ${provider.id}` : '';
  throw invalid(`${name} need a harness on a provider that serves ${medium}${example}`);
}

function checkTools(
  registry: Registry,
  harnesses: ReadonlyMap<string, HarnessEntry>,
  entries: readonly ToolEntry[],
): { tools: ToolDefinition[]; builtin: BuiltinLevel | null } {
  const builtins = entries.filter((entry) => entry.kind === 'builtin');
  if (builtins.length > 1) throw invalid('tools take at most one builtin entry');
  const tools: ToolDefinition[] = [];
  for (const entry of entries) {
    if (entry.kind === 'tool') tools.push(entry);
    if (entry.kind === 'set') {
      if (entry.needs) checkMedia(registry, harnesses, { name: entry.name, needs: entry.needs });
      tools.push(...entry.tools);
    }
  }
  // One definition listed by two sets is one tool; two definitions under one name are refused.
  const byName = new Map<string, ToolDefinition>();
  for (const tool of tools) {
    const known = byName.get(tool.name);
    if (known !== undefined && known !== tool) throw invalid(`tool '${tool.name}' is listed twice`);
    byName.set(tool.name, tool);
  }
  return { tools: [...byName.values()], builtin: builtins[0]?.level ?? null };
}

function checkSinks(sinks: readonly EventSink[]): {
  logDir: string | undefined;
  hasLog: (runId: string) => boolean;
  replayLog: ((runId: string) => LogReplay) | undefined;
  openLog: ((runId: string) => LogFile) | undefined;
  callbacks: ((e: LogEvent) => void)[];
} {
  const dirs = sinks.filter((sink) => sink.kind === 'dir');
  if (dirs.length > 1) throw invalid('eventLog takes at most one eventLogDir');
  const callbacks = sinks.flatMap((sink) => (sink.kind === 'callback' ? [sink.fn] : []));
  const dir = dirs[0];
  return {
    logDir: dir?.dir,
    hasLog: dir?.hasLog ?? (() => false),
    replayLog: dir?.replay,
    openLog: dir?.open,
    callbacks,
  };
}

/** One media adapter per provider a declared harness's key is for, where the build carries one. */
function mediaAdapters(
  registry: Registry,
  harnesses: ReadonlyMap<string, HarnessEntry>,
): Map<string, MediaAdapter> {
  const made = new Map<string, MediaAdapter>();
  for (const { access } of harnesses.values()) {
    if (access.kind !== 'apiKey' || made.has(access.provider)) continue;
    const make =
      registry.media !== undefined && Object.hasOwn(registry.media, access.provider)
        ? registry.media[access.provider]
        : undefined;
    if (make !== undefined) made.set(access.provider, make());
  }
  return made;
}

/**
 * Each API-key harness whose provider has a media adapter here, given that adapter's flow for a picture of `run()`'s
 * input given as bytes, on the harness's key (P6, D16). Without one, the harness sends the bytes inline.
 */
function withPictureLinks(
  harnesses: ReadonlyMap<string, HarnessEntry>,
  media: ReadonlyMap<string, MediaAdapter>,
): Map<string, HarnessEntry> {
  const linked = new Map<string, HarnessEntry>();
  for (const [id, entry] of harnesses) {
    const { access } = entry;
    const adapter = access.kind === 'apiKey' ? media.get(access.provider) : undefined;
    if (access.kind !== 'apiKey' || adapter?.link === undefined) {
      linked.set(id, entry);
      continue;
    }
    const keyed = { apiKey: access.apiKey };
    const link = adapter.link.bind(adapter);
    linked.set(id, {
      ...entry,
      access: { ...access, link: (picture, signal) => link(keyed, picture, signal) },
    });
  }
  return linked;
}

function checkMaxSteps(maxSteps: number | undefined): number {
  if (maxSteps === undefined) return defaults.maxSteps;
  if (maxSteps === Infinity || (Number.isInteger(maxSteps) && maxSteps > 0)) return maxSteps;
  throw invalid('maxSteps must be a positive integer or Infinity');
}

/** An agent's settings checked: what a run and the job core read. Throws `invalid` on a configuration it cannot serve. */
export function agentSetup<R extends Registry>(
  registry: R,
  config: AgentConfig<R['harnesses']>,
  internals: AgentInternals,
): AgentSetup {
  const checked = checkHarnesses(registry, config);
  const media = mediaAdapters(registry, checked);
  const harnesses = withPictureLinks(checked, media);
  return {
    registry,
    harnesses,
    ...checkTools(registry, harnesses, config.tools ?? []),
    workspace: config.workspace ?? false,
    mcp: config.mcp ?? {},
    ...checkSinks(config.eventLog ?? []),
    maxSteps: checkMaxSteps(config.maxSteps),
    random: internals.random ?? Math.random,
    retryDelaysMs: internals.retryDelaysMs ?? RETRY_DELAYS_MS,
    tmpRoot: internals.tmpRoot,
    files: internals.files,
    workDir: internals.workDir,
    media,
  };
}

const notBuilt = (): never => {
  throw invalid(
    'video is not built: the steps a new media kind takes are in devkit/how-to/add-a-media-kind.md',
  );
};

/** Creates an agent on `registry`, failing loudly on a configuration it cannot serve (RFC §7.1). */
export function createAgentFrom<R extends Registry>(
  registry: R,
  config: AgentConfig<R['harnesses']>,
  internals: AgentInternals,
): Agent {
  const setup = agentSetup(registry, config, internals);
  const jobs = mediaJobs(setup);
  const image = Object.assign((options: ImageOptions) => jobs.create('image', options), {
    get: (id: string): ImageJob => {
      const held = heldFromId(setup, 'image', id);
      return jobFor(held, metaOf(held));
    },
  });
  // The door's options and id are read by no code until a video adapter is built: `notBuilt` throws first.
  const video: MediaDoor<VideoOptions, VideoJob> = Object.assign(
    (): Promise<VideoJob> => notBuilt(),
    {
      get: (): VideoJob => notBuilt(),
    },
  );
  return { run: (options) => startRun(setup, options), image, video };
}
