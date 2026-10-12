// Every ready-made tool entry lives in this file, each with its doc comment (RFC §7): the list of presets.
import type { BuiltinLevel, JsonSchema, Medium } from '../contracts.js';
import { AgentError } from '../errors.js';
import { callIdOf, orchestration, type Orchestration, type ToolContext } from '../orchestration.js';
import { unsupportedKeyword } from '../tool-args.js';

/** The harness's own tools at a level. */
export interface BuiltinEntry {
  readonly kind: 'builtin';
  readonly level: BuiltinLevel;
}

/** A tool of ours: its handler runs in the host's process. */
export interface ToolDefinition {
  readonly kind: 'tool';
  readonly name: string;
  readonly description: string;
  readonly input: JsonSchema;
  readonly handler: (args: unknown, context: ToolContext) => unknown;
  readonly maxResultTokens?: number;
}

/** A ready-made set of our tools; `needs` names the medium a declared harness's provider must serve. */
export interface ToolSet {
  readonly kind: 'set';
  readonly name: string;
  readonly tools: readonly ToolDefinition[];
  readonly needs?: Medium;
}

export type ToolEntry = BuiltinEntry | ToolDefinition | ToolSet;

/**
 * The harness's own tools, chosen by level, never listed (RFC §8, D10): `'read'` reads and searches files, `'all'`
 * also writes, edits and runs commands. No `builtin` entry gives a session no environment tools. Each harness
 * declares the exact vendor tools each level gives (`src/declarations/index.ts`).
 */
export function builtin(level: BuiltinLevel): BuiltinEntry {
  if (level !== 'read' && level !== 'all') {
    throw new AgentError('invalid', `builtin takes 'read' or 'all', not '${String(level)}'`);
  }
  return { kind: 'builtin', level };
}

const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

export interface ToolOptions {
  readonly name: string;
  readonly description: string;
  /** JSON Schema only (D13); a host with zod calls `z.toJSONSchema()`. */
  readonly input: JsonSchema;
  /** Gets the checked arguments and the call's context: the session that called it, and the run's abort signal. */
  readonly handler: (args: unknown, context: ToolContext) => unknown;
  /** The cap on one result, in tokens (D13). */
  readonly maxResultTokens?: number;
}

/**
 * A tool of our own (RFC §8): the same under every harness. The core coerces and checks the arguments against
 * `input` before `handler` runs, and a failed check is a tool error the model reads (D13). A schema keyword the
 * check cannot evaluate is refused here, by name.
 */
export function defineTool(options: ToolOptions): ToolDefinition {
  if (!TOOL_NAME.test(options.name)) {
    throw new AgentError(
      'invalid',
      `tool name '${options.name}' must be 1-64 letters, digits, '_' or '-'`,
    );
  }
  const keyword = unsupportedKeyword(options.input);
  if (keyword) {
    throw new AgentError(
      'invalid',
      `tool '${options.name}': schema keyword ${keyword} is not supported`,
    );
  }
  const tokens = options.maxResultTokens;
  if (tokens !== undefined && !(Number.isInteger(tokens) && tokens > 0)) {
    throw new AgentError(
      'invalid',
      `tool '${options.name}': maxResultTokens must be a positive integer`,
    );
  }
  return { kind: 'tool', ...options };
}

const text = { type: 'string' } as const;
const ids = { type: 'array', items: text } as const;
const STATUS = {
  type: 'string',
  enum: ['todo', 'in_progress', 'blocked', 'done', 'cancelled'],
} as const;

const batch = (key: string, item: JsonSchema): JsonSchema => ({
  type: 'object',
  properties: { [key]: { type: 'array', items: item } },
  required: [key],
});

/** One of the run's own tools: its handler is the run's `Orchestration` call of the same name. */
function runTool(
  name: string,
  spec: { description: string; input: JsonSchema; call: keyof Orchestration },
): ToolDefinition {
  return {
    kind: 'tool',
    name,
    description: spec.description,
    input: spec.input,
    handler: (args, context) =>
      orchestration(context)[spec.call](context.sessionId, args, callIdOf(context)),
  };
}

/**
 * The run's sessions (RFC §11): `session_create` starts a batch of child sessions, each on a category of the routing
 * table and at most its creator's tooling, and returns once each has started or failed (D29 S1, S12); a child's finished turn reaches its creator
 * as a message. `session_message` sends messages to the run's sessions; `session_list` and `session_read` show them.
 * Every id is the run's own: one from another run is unknown.
 */
export const sessionTools: ToolSet = {
  kind: 'set',
  name: 'sessionTools',
  tools: [
    runTool('session_create', {
      description:
        "Starts child sessions, each with a prompt, a model category and optionally a tooling level no higher than yours. Returns once every child has started or failed: entry N of sessions answers item N, with its session_id or an error. Each child's finished turn reaches you as a message.",
      input: batch('sessions', {
        type: 'object',
        properties: {
          prompt: text,
          model: { description: 'a category of the routing table' },
          tooling: { type: 'string', enum: ['none', 'builtin', 'full'] },
        },
        required: ['prompt', 'model'],
      }),
      call: 'sessionCreate',
    }),
    runTool('session_message', {
      description:
        "Sends messages to the run's sessions: delivered during the target's turn, or as the input of its next one.",
      input: batch('messages', {
        type: 'object',
        properties: { session_id: text, text },
        required: ['session_id', 'text'],
      }),
      call: 'sessionMessage',
    }),
    runTool('session_list', {
      description: "Lists the run's sessions, or the children of one.",
      input: { type: 'object', properties: { parent_session_id: text } },
      call: 'sessionList',
    }),
    runTool('session_read', {
      description:
        'Reads sessions: parent, prompt, model, status (running; idle; or error, with its error, after which a message cannot reach it: create a new session) and last result. A stopped session shows idle.',
      input: { type: 'object', properties: { session_ids: ids }, required: ['session_ids'] },
      call: 'sessionRead',
    }),
  ],
};

/**
 * The run's work tree (RFC §11, D4): `task_create`, `task_update`, `task_read`, `task_list` and `task_log`, each on a
 * batch. Statuses are `todo`, `in_progress`, `blocked`, `done` and `cancelled`; an update needs a note; a task is not
 * `done` while a child task is open; its holder is the session that last set it `in_progress`, which continuing the
 * run wakes.
 */
export const taskTools: ToolSet = {
  kind: 'set',
  name: 'taskTools',
  tools: [
    runTool('task_create', {
      description:
        'Creates tasks, each with a title, optionally a parent task and a status (default todo).',
      input: batch('tasks', {
        type: 'object',
        properties: { title: text, parent_task_id: text, status: STATUS },
        required: ['title'],
      }),
      call: 'taskCreate',
    }),
    runTool('task_update', {
      description:
        'Updates tasks: a status, and always a note. Setting in_progress makes you the holder; done needs every child task done or cancelled.',
      input: batch('updates', {
        type: 'object',
        properties: { task_id: text, status: STATUS, note: text },
        required: ['task_id', 'note'],
      }),
      call: 'taskUpdate',
    }),
    runTool('task_read', {
      description: 'Reads tasks with their notes.',
      input: { type: 'object', properties: { task_ids: ids }, required: ['task_ids'] },
      call: 'taskRead',
    }),
    runTool('task_list', {
      description: "Lists the run's tasks, optionally by status or parent task.",
      input: { type: 'object', properties: { status: STATUS, parent_task_id: text } },
      call: 'taskList',
    }),
    runTool('task_log', {
      description: 'Adds notes to tasks without changing them.',
      input: batch('entries', {
        type: 'object',
        properties: { task_id: text, note: text },
        required: ['task_id', 'note'],
      }),
      call: 'taskLog',
    }),
  ],
};

/**
 * The run's jobs, shared by every media kind's set (decision 14): `job_list`, `job_read`, `job_wait` and `job_cancel`,
 * each from the run's table and refusing an id outside it. Each answer names the job's kind.
 */
const jobTools: readonly ToolDefinition[] = [
  runTool('job_list', {
    description: "Lists the run's media jobs, each with its kind and status.",
    input: { type: 'object', properties: {} },
    call: 'jobList',
  }),
  runTool('job_read', {
    description:
      'Reads media jobs: kind, status (in_progress, finished or failed), the paths of a finished job’s files in the run folder, cost, and the error of a failed job or of the last failed check.',
    input: { type: 'object', properties: { job_ids: ids }, required: ['job_ids'] },
    call: 'jobRead',
  }),
  runTool('job_wait', {
    description:
      'Waits until every job named is finished or failed, or timeoutMs passes (default and cap 15 minutes), or the run stops; then answers as job_read.',
    input: {
      type: 'object',
      properties: { job_ids: ids, timeoutMs: { type: 'integer' } },
      required: ['job_ids'],
    },
    call: 'jobWait',
  }),
  runTool('job_cancel', {
    description:
      'Asks the provider to cancel media jobs. A job stays in progress until the provider answers finally, and may still finish and be billed.',
    input: { type: 'object', properties: { job_ids: ids }, required: ['job_ids'] },
    call: 'jobCancel',
  }),
];

/**
 * Image jobs for a session that decides itself (P1): `image_create` submits one job on the `image-high` category and
 * answers its id at once; the `job_*` tools follow it. `images` are references: each a path of a file in the folder
 * the session works in or in the run folder, read as `mediaReferenceBytes` at most and otherwise refused in one
 * sentence that says nothing of what is at the path, or an `https:` link, passed to the provider as it is. A link
 * given to a session reaches its model vendor and transcript. The run polls its jobs in the background and keeps
 * their files in the run folder; neither `stop()` nor `kill()` cancels one. The agent needs a declared harness on a
 * provider that serves images.
 */
export const imageTools: ToolSet = {
  kind: 'set',
  name: 'imageTools',
  needs: 'image',
  tools: [
    runTool('image_create', {
      description:
        'Starts an image job from a prompt and, where the model takes them, reference images: paths of files in the working folder, or https links. Answers the job id at once; read or wait for the job with the job_* tools.',
      input: {
        type: 'object',
        properties: {
          prompt: text,
          images: ids,
          size: {
            anyOf: [
              text,
              {
                type: 'object',
                properties: { width: { type: 'integer' }, height: { type: 'integer' } },
                required: ['width', 'height'],
              },
            ],
          },
        },
        required: ['prompt'],
      },
      call: 'imageCreate',
    }),
    ...jobTools,
  ],
};
