// The edge entry (dist/edge.js, RFC §6): createAgent bound to the edge registry, taking each harness as its own
// package built it (D17 R2), and the presets. What a Worker resolves the package to. It has no file system of its
// own: the run folder is written on the one a harness passed in brings. It exports no `eventLogDir`: a Worker's events go to an `onEvent` callback.
import { createAgentFrom, type Agent } from './agent.js';
import { passed, withoutFiles, type AgentConfig } from './built.js';
import type { Category } from './declarations/routing.js';
import { AgentError } from './errors.js';
import { EDGE_TMP_ROOT, edgeRegistry } from './registry.edge.js';
import { modelsOf, type CategoryModels } from './routing.js';
import { pathsAreUrls } from './runtime-fs.js';

/**
 * Creates an agent on the edge build (RFC §7), over the harnesses passed in: each under its own name, as its
 * package's factory built it for this build. Fails loudly on a configuration it cannot serve (RFC §7.1), and on a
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
  const made = passed(edgeRegistry, config);
  if (made.files === undefined) throw withoutFiles(made);
  return createAgentFrom(made.registry, made.config, { tmpRoot: EDGE_TMP_ROOT, files: made.files });
}

/**
 * A read of the routing table as this build has it, for a host that picks a model itself: every category, or the
 * ones named, each `{ kind, cells }`. A cell is an exact model with its priority, `{ harness, id, effort, priority }`,
 * which `run({ model })` and `image({ model })` take as it is. Cells come in priority order from 0, and in the table's
 * order within one priority; `run()` picks at random among cells of equal priority, so the order within one priority
 * is not the order `run()` tries. Every category of the table is a key in every build: one this build carries no
 * cell of, as every text category here, has `cells: []`. A name that is no category throws, naming it and the ones
 * that exist; an empty list gives an empty record. The result is made anew at each call and frozen throughout.
 *
 * Its type follows what it is given: with no list, every category; with a list of category names, those keys, so a
 * list typed `Category[]` claims every key whatever it holds; with any other list of strings, or one that may be
 * absent, any key, each possibly missing.
 */
export function models(categories?: undefined): Readonly<Record<Category, CategoryModels>>;
export function models<C extends Category>(
  categories: readonly C[],
): Readonly<Record<C, CategoryModels>>;
export function models(categories?: readonly string[]): Readonly<Record<string, CategoryModels>>;
export function models(categories?: readonly string[]): Readonly<Record<string, CategoryModels>> {
  return modelsOf(edgeRegistry, categories);
}

export { builtin, defineTool, imageTools, sessionTools, taskTools } from './tools/presets.js';
export { onEvent } from './log.js';

export type { AgentConfig, BuiltHarness, HarnessesConfig } from './built.js';
export type { Agent, InputPart, MediaDoor, Run, RunInput, RunOptions } from './agent.js';
export type {
  ImageFile,
  ImageJob,
  ImageOptions,
  Job,
  JobMeta,
  JobState,
  MediaJobOptions,
  VideoFile,
  VideoJob,
  VideoOptions,
} from './jobs.js';
export type { Category } from './declarations/routing.js';
export type { CategoryModel, CategoryModels } from './routing.js';
export type {
  BuiltinLevel,
  Cost,
  Effort,
  JsonSchema,
  McpServer,
  MediaInput,
  MediaKind,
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
