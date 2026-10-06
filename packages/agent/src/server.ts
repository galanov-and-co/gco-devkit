// The package's root entry (dist/server.js): createAgent bound to the server registry, and the presets.
import { createAgentFrom, type Agent, type AgentConfig } from './agent.js';
import { serverInternals } from './host.server.js';
import { serverRegistry } from './registry.server.js';

/** Creates an agent on the server build (RFC §7). Fails loudly on a configuration it cannot serve (RFC §7.1). */
export function createAgent(config: AgentConfig<typeof serverRegistry.harnesses>): Agent {
  return createAgentFrom(serverRegistry, config, serverInternals());
}

export { builtin, defineTool, imageTools, sessionTools, taskTools } from './tools/presets.js';
export { eventLogDir } from './log.server.js';
export { onEvent } from './log.js';
export {
  LIMIT_COOLDOWN_MS,
  RETRIES,
  RETRY_AFTER_MAX_MS,
  RETRY_DELAYS_MS,
  RETRY_JITTER,
  RETRY_NOTE,
} from './declarations/defaults.js';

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
