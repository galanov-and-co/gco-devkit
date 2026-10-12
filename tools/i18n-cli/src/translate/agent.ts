/**
 * The one module that imports `@galanov-and-co/agent`, an optional peer of the tool: `translate` loads it from here
 * when it runs, so `sync`, `check` and the preflight never load a vendor SDK, and a project that does not translate
 * need not install one.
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

/**
 * What the tool calls of the package, in the tool's own types, so no built `.d.ts` names the peer. `loadAgent` assigns
 * the package to it, so the build fails when the package stops fitting.
 */
export interface AgentModule {
  createAgent(config: { readonly harnesses: Readonly<Partial<Record<Provider, { readonly auth: 'subscription' }>>> }): { run(call: AgentCall): AgentRun };
  models(categories: readonly string[]): Readonly<Record<string, { readonly cells: readonly AgentCell[] } | undefined>>;
}

/** The package. @throws what Node throws when the import fails; `agentAbsent` tells the one case apart. */
export const loadAgent = (): Promise<AgentModule> => import('@galanov-and-co/agent');

/**
 * Whether `error` is Node finding no agent to import: the project does not install it. An agent installed without one
 * of its own dependencies fails with the same code and names the agent's path later in its message, so the message
 * must start with the agent's name.
 */
export function agentAbsent(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return code === 'ERR_MODULE_NOT_FOUND' && typeof message === 'string' && message.startsWith("Cannot find package '@galanov-and-co/agent' imported from");
}

/**
 * The range of the agent the tool declares as its peer, as a project's own manifest writes it: read when asked from
 * the tool's `package.json`, which the workspace holds with the `workspace:` protocol and the packed tool without.
 */
export function peerRange(manifest: URL | string = new URL('../../package.json', import.meta.url)): string {
  const { peerDependencies } = JSON.parse(readFileSync(manifest, 'utf8')) as { peerDependencies: Record<string, string> };
  return (peerDependencies['@galanov-and-co/agent'] as string).replace(/^workspace:/, '');
}

/**
 * Why `translate` cannot run here, in one line, when the project does not install the agent; undefined when the
 * agent loads. @throws any other failure of the import, as itself.
 */
export async function ready(load: () => Promise<unknown> = loadAgent, manifest?: URL | string): Promise<string | undefined> {
  try {
    await load();
    return undefined;
  } catch (error) {
    if (!agentAbsent(error)) throw error;
    return (
      `gco-i18n: translate needs @galanov-and-co/agent, which this project does not install. Run \`pnpm add -D -w '@galanov-and-co/agent@${peerRange(manifest)}'\` at the workspace root; ` +
      'the one pnpm setting it needs first is in "The model layer" of node_modules/@galanov-and-co/i18n-cli/README.md; nothing was changed'
    );
  }
}
