// A harness as its own package built it (D17 R2), and `createAgent`'s config over such harnesses. The core carries
// no adapter: each comes in under its harness's name, from the package that holds the vendor's code, and is checked
// here before the agent's own checks (src/agent.ts) read its auth. Every name in a message comes from the config or
// the registry's declarations.
import { checkHarnesses, type AgentConfig as PlainConfig, type AuthFor } from './agent.js';
import type { Build, HarnessDeclaration, HarnessFactory, Registry } from './contracts.js';
import { AgentError } from './errors.js';
import type { FolderFiles } from './run-folder.js';

/**
 * A harness ready for `createAgent`: what a harness package's factory returns (`pi({ auth })`, `claude({ auth })`,
 * `codex({ auth })`). A host passes it on as it is, under the harness's own name.
 */
export interface BuiltHarness<Id extends string = string, Auth = unknown> {
  /** The harness's name: the key it is passed under. */
  readonly id: Id;
  /** The build its adapter was made for; a package with both gives each from the entry that build resolves. */
  readonly build: Build;
  /** The access the host named, checked by `createAgent` against what the harness declares. */
  readonly auth: Auth;
  /** Starts the harness's sessions. */
  readonly adapter: HarnessFactory;
  /**
   * The file system a run's folder is written on, where the build has none of its own: the edge build takes it from
   * the harness, whose package holds the environment a Worker's sessions work in.
   */
  readonly files?: FolderFiles;
}

/** The `harnesses` field, derived from the declarations: each name takes that harness, built with an auth it declares. */
export type HarnessesConfig<H extends readonly HarnessDeclaration[]> = {
  readonly [D in H[number] as D['id']]?: BuiltHarness<D['id'], AuthFor<D['auth'][number]>>;
};

/** `createAgent`'s config: `AgentConfig` of src/agent.ts, with each harness as its package built it. */
export interface AgentConfig<
  H extends readonly HarnessDeclaration[] = readonly HarnessDeclaration[],
> extends Omit<PlainConfig<H>, 'harnesses'> {
  /** The only harnesses the agent may use, each as its package built it, one access each (RFC §5). */
  readonly harnesses: HarnessesConfig<H>;
}

/** What `createAgentFrom` takes, made from a config of built harnesses. */
export interface Passed<R extends Registry> {
  /** The build's registry with the adapters passed in. */
  readonly registry: R;
  /** The config with each harness as its auth. */
  readonly config: PlainConfig<R['harnesses']>;
  /** The file system the first harness that brings one brought. */
  readonly files: FolderFiles | undefined;
}

const invalid = (message: string): AgentError => new AgentError('invalid', message);

const isBuilt = (value: object): value is BuiltHarness =>
  typeof (value as Partial<BuiltHarness>).id === 'string' &&
  typeof (value as Partial<BuiltHarness>).build === 'string' &&
  typeof (value as Partial<BuiltHarness>).adapter === 'function';

/**
 * Checks each harness passed in and puts its adapter in the registry. A name the registry does not declare, or one
 * this build cannot run, is left for the agent's own checks to refuse in their words.
 */
export function passed<R extends Registry>(
  registry: R,
  config: AgentConfig<R['harnesses']>,
): Passed<R> {
  const adapters: Record<string, HarnessFactory> = { ...registry.adapters };
  const plain: Record<string, { auth: unknown }> = {};
  let files: FolderFiles | undefined;
  const given = Object.entries(config.harnesses as Record<string, object | undefined>);
  for (const [id, value] of given) {
    if (value === undefined) continue;
    plain[id] = { auth: (value as { auth?: unknown }).auth };
    const declaration = registry.harnesses.find((d) => d.id === id);
    if (!declaration?.builds.includes(registry.build)) continue;
    if (!isBuilt(value)) {
      throw invalid(
        `${id} must be passed as its package builds it: ${id}({ auth }) from @galanov-and-co/agent-${id}`,
      );
    }
    if (value.id !== id) throw invalid(`the harness passed as '${id}' was built as ${value.id}`);
    if (value.build !== registry.build) {
      throw invalid(
        `${id} was built for the ${value.build} build, and this is the ${registry.build} build`,
      );
    }
    adapters[id] = value.adapter;
    files ??= value.files;
  }
  return {
    registry: { ...registry, adapters },
    config: { ...config, harnesses: plain } as PlainConfig<R['harnesses']>,
    files,
  };
}

/**
 * The refusal of a config whose harnesses bring no file system, in a build with none of its own. The agent's own
 * checks come first, so a config they refuse is refused in their words.
 */
export function withoutFiles<R extends Registry>(made: Passed<R>): AgentError {
  checkHarnesses(made.registry, made.config);
  return invalid(
    'the edge build has no file system of its own: pass a harness whose package brings one',
  );
}
