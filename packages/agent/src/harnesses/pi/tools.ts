// A Pi session's tools (D10, D13): the vendor's own per built-in level, and ours as `pi-durable` tools whose
// `execute` calls the core. A tool invocation awaits `execute`, and an abort only fires the invocation's signal, so
// the call-back is raced against that signal: a handler that ignores it cannot hold up a kill (D20).
import type { TSchema } from '@earendil-works/pi-ai';
import {
  defineExtension,
  defineTool,
  type Extension,
  type ToolRegistration,
} from '@earendil-works/pi-durable';
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from '@earendil-works/pi-durable/tools';

import { pi } from './harness.js';
import type { Build, BuiltinLevel, SessionSpec, SessionTools, ToolSpec } from '../../contracts.js';
import { childEnv } from '../child-env.js';

type AnyTool = ToolRegistration<TSchema>;

/**
 * The vendor's tools at a level in a build, in the declaration's order (D10). `bash`, which the server build alone
 * lists, runs on D15's allowlist alone.
 */
export function builtinTools(level: BuiltinLevel | null, build: Build): AnyTool[] {
  if (level === null) return [];
  const made: Readonly<Record<string, () => AnyTool>> = {
    read: () => createReadTool(),
    write: () => createWriteTool(),
    edit: () => createEditTool(),
    bash: () =>
      createBashTool({
        prepare: (execution) => {
          execution.env = { ...childEnv(process.env, pi.env), ...execution.env };
          execution.inheritEnv = false;
        },
      }),
  };
  return (pi.tools[level][build] as readonly string[]).map((name) => made[name]!());
}

/** Rejects when `signal` aborts, without waiting for `work`. */
function raced<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work;
  return new Promise<T>((resolve, reject) => {
    const abort = (): void =>
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function ourTool(spec: ToolSpec, tools: SessionTools): AnyTool {
  return defineTool({
    name: spec.name,
    description: spec.description,
    parameters: spec.input,
    execute: async (args, api, context) => {
      const result = await raced(
        tools.call({ callId: api.callId, name: spec.name, args }),
        context.abortSignal,
      );
      return { content: [{ type: 'text', text: result.text }], isError: !result.ok };
    },
  });
}

/** The session's tools, the vendor's first: what its extension offers and nothing else. */
export const sessionTools = (
  spec: Pick<SessionSpec, 'builtin' | 'tools'>,
  build: Build,
): AnyTool[] => [
  ...builtinTools(spec.builtin, build),
  ...spec.tools.specs.map((tool) => ourTool(tool, spec.tools)),
];

/** One session's extension, named for it: a conversation selects exactly this one. */
export const sessionExtension = (name: string, tools: readonly AnyTool[]): Extension =>
  defineExtension({ name, tools });
