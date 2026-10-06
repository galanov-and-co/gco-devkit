// The edge entry (dist/edge.js, RFC §6): createAgent bound to the edge registry, and the presets. What a Worker
// resolves the package to. It exports no `eventLogDir`: a Worker's events go to an `onEvent` callback.
import { createAgentFrom, type Agent, type AgentConfig } from './agent.js';
import { EDGE_TMP_ROOT, edgeRegistry } from './registry.edge.js';

/** Creates an agent on the edge build (RFC §7). Fails loudly on a configuration it cannot serve (RFC §7.1). */
export function createAgent(config: AgentConfig<typeof edgeRegistry.harnesses>): Agent {
  return createAgentFrom(edgeRegistry, config, { tmpRoot: EDGE_TMP_ROOT });
}

export { builtin, defineTool, sessionTools, taskTools } from './tools/presets.js';
export { onEvent } from './log.js';

export type {
  Agent,
  AgentConfig,
  HarnessesConfig,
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
