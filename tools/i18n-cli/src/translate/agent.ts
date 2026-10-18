/**
 * The one module that imports `@galanov-and-co/agent` and the harness packages `translate` runs on,
 * `@galanov-and-co/agent-claude` and `@galanov-and-co/agent-codex`, each an optional peer of the tool: `translate`
 * loads them from here when it runs, so `sync`, `check` and the preflight never load a vendor SDK, and a project that
 * does not translate need not install one. A harness package brings its vendor's SDK; the agent brings none.
 */
import { readFileSync } from 'node:fs';

import type { Provider } from './client.js';

/** A cell of a routing row as the package's `models()` lists it. */
export interface AgentCell {
  readonly harness: string;
  readonly id: string;
  readonly effort: string;
}

/** One call: an exact model, with no tools and no settings of the user's. */
export interface AgentCall {
  readonly input: string;
  readonly model: { readonly harness: string; readonly id: string; readonly effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max' };
  readonly tooling: 'none';
}

/** A run's stream as the client reads it: events are told apart by `type`, and the last is `done` or `error`. */
export type AgentEvent =
  | { readonly type: 'done'; readonly text: string; readonly usage: { readonly input: number; readonly cached: number; readonly output: number } }
  | { readonly type: 'error'; readonly kind: string; readonly message: string }
  | { readonly type: 'text' | `${string}.${string}` };

export interface AgentRun extends AsyncIterable<AgentEvent> {
  /** Kills the run's vendor process at once; resolves, never rejects. */
  kill(): Promise<void>;
}

/** The one access the tool declares for a harness (decisions.md PD-178): the vendor CLI's subscription login, never a key. */
export interface HarnessOptions {
  readonly auth: 'subscription';
}

/** A harness as its package's factory built it, which is what the agent takes under the harness's name. */
export type BuiltHarness<P extends Provider = Provider> = HarnessOptions & { readonly id: P; readonly build: 'server' | 'edge' };

/**
 * What the tool calls of the package, in the tool's own types, so no built `.d.ts` names the peer. `loadAgent` assigns
 * the package to it, so the build fails when the package stops fitting.
 */
export interface AgentModule {
  createAgent(config: { readonly harnesses: { readonly [P in Provider]?: BuiltHarness<P> } }): { run(call: AgentCall): AgentRun };
  models(categories: readonly string[]): Readonly<Record<string, { readonly cells: readonly AgentCell[] } | undefined>>;
}

const AGENT = '@galanov-and-co/agent';

/** The package a product installs per harness: each brings its vendor's SDK, and the agent takes what its factory builds. */
export const HARNESS_PACKAGE: Readonly<Record<Provider, string>> = { claude: '@galanov-and-co/agent-claude', codex: '@galanov-and-co/agent-codex' };

/** The package. @throws what Node throws when the import fails; `agentAbsent` tells the one case apart. */
export const loadAgent = (): Promise<AgentModule> => import('@galanov-and-co/agent');

/** A harness package's factory, in the tool's own types: the build fails when a package's factory stops fitting. */
type Factories = { readonly [P in Provider]: () => Promise<(options: HarnessOptions) => BuiltHarness<P>> };
const FACTORIES: Factories = {
  claude: async () => (await import('@galanov-and-co/agent-claude')).claude,
  codex: async () => (await import('@galanov-and-co/agent-codex')).codex,
};

/**
 * The factory of `provider`'s harness package. @throws what Node throws when the import fails; `agentAbsent` with
 * the package's name tells the one case apart.
 */
export const loadHarness = <P extends Provider>(provider: P): Promise<(options: HarnessOptions) => BuiltHarness<P>> => FACTORIES[provider]();

/**
 * Whether `error` is Node finding no package `name` to import (the agent unless named): the project does not install
 * it. A package installed without one of its own dependencies fails with the same code and names the package's path
 * later in its message, so the message must start with the package's name.
 */
export function agentAbsent(error: unknown, name: string = AGENT): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 'ERR_MODULE_NOT_FOUND' && typeof message === 'string' && message.startsWith(`Cannot find package '${name}' imported from`);
}

/**
 * The range of the package `name` (the agent unless named) the tool declares as its peer, as a project's own manifest
 * writes it: read when asked from the tool's `package.json`, which the workspace holds with the `workspace:` protocol
 * and the packed tool without.
 */
export function peerRange(manifest: URL | string = new URL('../../package.json', import.meta.url), name: string = AGENT): string {
  const { peerDependencies } = JSON.parse(readFileSync(manifest, 'utf8')) as { peerDependencies: Record<string, string> };
  return (peerDependencies[name] as string).replace(/^workspace:/, '');
}

/** The argument of `pnpm add` that installs `name` on the tool's peer range. */
const installing = (name: string, manifest?: URL | string): string => `'${name}@${peerRange(manifest, name)}'`;

/**
 * Why `translate` cannot run here, in one line, when the project does not install the agent; undefined when the
 * agent loads. The command names the agent and the harness package of each provider. @throws any other failure of
 * the import, as itself.
 */
export async function ready(load: () => Promise<unknown> = loadAgent, manifest?: URL | string): Promise<string | undefined> {
  try {
    await load();
    return undefined;
  } catch (error) {
    if (!agentAbsent(error)) throw error;
    const packages = [AGENT, ...Object.values(HARNESS_PACKAGE)].map((name) => installing(name, manifest));
    return (
      'gco-i18n: translate needs @galanov-and-co/agent and the harness package of each provider it runs on, which this project does not install. ' +
      `Run \`pnpm add -D -w ${packages.join(' ')}\` at the workspace root, leaving out the harness package of a provider the project does not run on; nothing was changed`
    );
  }
}

/**
 * How {@link harnessesReady} loads a provider's harness (default: import it), the manifest whose peer ranges its install
 * command names, and whether the run may name one provider alone (default: true).
 */
export interface HarnessesReadyOptions {
  readonly load?: (provider: Provider) => Promise<unknown>;
  readonly manifest?: URL | string;
  readonly alone?: boolean;
}

/**
 * Why `translate` cannot run on `providers` here, in one line, when the project does not install the harness package
 * of one of them; undefined when each loads. A provider the run is not on is not asked for. Besides the command that
 * installs what is absent, the refusal names `--providers` with the providers whose package loads, which run without
 * it, when there are any and the run may name them: one provider alone runs only on a row that has a partner row
 * (`alone`). @throws any other failure of an import, as itself.
 */
export async function harnessesReady(providers: readonly Provider[], options: HarnessesReadyOptions = {}): Promise<string | undefined> {
  const { load = loadHarness, manifest, alone = true } = options;
  const absent: Provider[] = [];
  const installed: Provider[] = [];
  for (const provider of providers) {
    try {
      await load(provider);
      installed.push(provider);
    } catch (error) {
      if (!agentAbsent(error, HARNESS_PACKAGE[provider])) throw error;
      absent.push(provider);
    }
  }
  if (absent.length === 0) return undefined;
  const names = absent.map((provider) => HARNESS_PACKAGE[provider]);
  const named = installed.length > 1 || (installed.length === 1 && alone);
  const around = named ? `, or run on ${installed.join(' and ')} alone with \`--providers ${installed.join(',')}\`` : '';
  return (
    `gco-i18n: translate runs on ${absent.join(' and ')} through ${names.join(' and ')}, which this project does not install. ` +
    `Run \`pnpm add -D -w ${names.map((name) => installing(name, manifest)).join(' ')}\` at the workspace root${around}; nothing was changed`
  );
}
