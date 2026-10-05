// The run's work tree (RFC §11, D4): the handlers behind `taskTools`. Each call takes a batch, checked whole before
// any event is logged, so a refused batch changes nothing. State lives in the log: each change is an event.
import type { EventDraft } from './events.js';
import type { RunState, TaskState } from './log.js';
import { refused } from './orchestration.js';

export const TASK_STATUSES = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'] as const;
const CLOSED = new Set<string>(['done', 'cancelled']);

/** What the task tools need from the run. */
export interface TaskHost {
  readonly state: RunState;
  emit(draft: EventDraft): void;
  newId(): string;
}

type Args = Record<string, unknown>;

function items(args: unknown, key: string): Args[] {
  const list = (args as Args)[key] as Args[];
  if (list.length === 0) throw refused(`${key} is empty: pass at least one`);
  return list;
}

function note(item: Args): string {
  const value = item['note'];
  if (typeof value !== 'string' || value.trim() === '') throw refused('an update needs a note');
  return value;
}

/** The tasks as a batch sees them: the run's, with the batch's earlier items applied. */
class View {
  private readonly added = new Map<string, { parent?: string; status: string }>();
  private readonly statuses = new Map<string, string>();

  constructor(private readonly state: RunState) {}

  has(id: string): boolean {
    return this.state.tasks.has(id) || this.added.has(id);
  }

  need(id: unknown): string {
    if (typeof id !== 'string' || !this.has(id)) throw refused(`unknown task ${String(id)}`);
    return id;
  }

  add(id: string, task: { parent?: string; status: string }): void {
    this.added.set(id, task);
  }

  setStatus(id: string, status: string): void {
    this.statuses.set(id, status);
  }

  /** A task's children not done or cancelled. */
  openChildren(id: string): string[] {
    const open: string[] = [];
    const visit = (childId: string, parent: string | undefined, status: string): void => {
      if (parent === id && !CLOSED.has(this.statuses.get(childId) ?? status)) open.push(childId);
    };
    for (const [childId, task] of this.state.tasks) visit(childId, task.parentTaskId, task.status);
    for (const [childId, task] of this.added) visit(childId, task.parent, task.status);
    return open;
  }
}

export function taskCreate(host: TaskHost, from: string, args: unknown): unknown {
  const view = new View(host.state);
  const drafts: EventDraft[] = [];
  for (const item of items(args, 'tasks')) {
    const title = item['title'];
    if (typeof title !== 'string' || title.trim() === '') throw refused('a task needs a title');
    const parent =
      item['parent_task_id'] === undefined ? undefined : view.need(item['parent_task_id']);
    const status = (item['status'] as string | undefined) ?? 'todo';
    const taskId = host.newId();
    view.add(taskId, { ...(parent === undefined ? {} : { parent }), status });
    drafts.push({
      type: 'task.created',
      taskId,
      ...(parent === undefined ? {} : { parentTaskId: parent }),
      title,
      status,
      by: from,
    });
  }
  for (const draft of drafts) host.emit(draft);
  return { task_ids: drafts.map((draft) => (draft as { taskId: string }).taskId) };
}

export function taskUpdate(host: TaskHost, from: string, args: unknown): unknown {
  const view = new View(host.state);
  const drafts: EventDraft[] = [];
  for (const item of items(args, 'updates')) {
    const taskId = view.need(item['task_id']);
    const text = note(item);
    const status = item['status'] as string | undefined;
    if (status === 'done') {
      const open = view.openChildren(taskId);
      if (open.length > 0)
        throw refused(`task ${taskId} is not done while a child task is open: ${open.join(', ')}`);
    }
    if (status !== undefined) view.setStatus(taskId, status);
    drafts.push({
      type: 'task.updated',
      taskId,
      ...(status === undefined ? {} : { status }),
      ...(status === 'in_progress' ? { holder: from } : {}),
      note: text,
      by: from,
    });
  }
  for (const draft of drafts) host.emit(draft);
  return { updated: drafts.length };
}

export function taskLog(host: TaskHost, from: string, args: unknown): unknown {
  const view = new View(host.state);
  const drafts: EventDraft[] = [];
  for (const item of items(args, 'entries')) {
    drafts.push({
      type: 'task.logged',
      taskId: view.need(item['task_id']),
      note: note(item),
      by: from,
    });
  }
  for (const draft of drafts) host.emit(draft);
  return { logged: drafts.length };
}

function summary(taskId: string, task: TaskState): Args {
  return {
    task_id: taskId,
    title: task.title,
    ...(task.parentTaskId === undefined ? {} : { parent_task_id: task.parentTaskId }),
    status: task.status,
    ...(task.holder === undefined ? {} : { holder: task.holder }),
  };
}

export function taskRead(host: TaskHost, args: unknown): unknown {
  const view = new View(host.state);
  const taskIds = ((args as Args)['task_ids'] as unknown[]).map((id) => view.need(id));
  return {
    tasks: taskIds.map((taskId) => {
      const task = host.state.tasks.get(taskId)!;
      return { ...summary(taskId, task), created_by: task.createdBy, notes: task.notes };
    }),
  };
}

export function taskList(host: TaskHost, args: unknown): unknown {
  const { status, parent_task_id: parent } = args as Args;
  const tasks = [...host.state.tasks].filter(
    ([, task]) =>
      (status === undefined || task.status === status) &&
      (parent === undefined || task.parentTaskId === parent),
  );
  return { tasks: tasks.map(([taskId, task]) => summary(taskId, task)) };
}
