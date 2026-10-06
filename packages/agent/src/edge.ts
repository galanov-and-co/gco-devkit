// The edge entry (dist/edge.js, RFC §6): createAgent bound to the edge registry, and the presets. What a Worker
// resolves the package to. It exports no `eventLogDir`: a Worker's events go to an `onEvent` callback.
import { createAgentFrom, type Agent, type AgentConfig } from './agent.js';
import { AgentError } from './errors.js';
import { edgeInternals, edgeRegistry } from './registry.edge.js';
import { pathsAreUrls } from './runtime-fs.js';

/**
 * Creates an agent on the edge build (RFC §7). Fails loudly on a configuration it cannot serve (RFC §7.1), and on a
 * runtime whose file system does not show how it reads a path.
 */
export function createAgent(config: AgentConfig<typeof edgeRegistry.harnesses>): Agent {
  // Asked here, before anything starts: `pi-durable` catches what the environment's own ask throws when a session
  // opens, and sends the model request all the same.
  try {
    pathsAreUrls();
  } catch (cause) {
    throw new AgentError(
      'invalid',
      'the edge build cannot start: it cannot tell how this runtime’s node:fs reads a path',
      { cause },
    );
  }
  return createAgentFrom(edgeRegistry, config, edgeInternals);
}

export { builtin, defineTool, imageTools, sessionTools, taskTools } from './tools/presets.js';
export { onEvent } from './log.js';

export type {
  Agent,
  AgentConfig,
  HarnessesConfig,
  ImageOptions,
  InputPart,
  Run,
  RunInput,
  RunOptions,
} from './agent.js';
export type {
  BuiltinLevel,
  Cost,
  Effort,
  JsonSchema,
  McpServer,
  MediaInput,
  ToolingLevel,
  Usage,
} from './contracts.js';
export type { AgentError, AttemptError, ErrorInfo, ErrorKind, SkippedHarness } from './errors.js';
export type {
  DoneEvent,
  ErrorEvent,
  EventFields,
  EventOf,
  EventType,
  ExactModel,
  LogEvent,
  ModelChoice,
  Retry,
  RunStreamEvent,
  TextEvent,
} from './events.js';
export type { EventSink } from './log.js';
export type { ToolContext } from './orchestration.js';
export type {
  BuiltinEntry,
  ToolDefinition,
  ToolEntry,
  ToolOptions,
  ToolSet,
} from './tools/presets.js';
