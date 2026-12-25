# @galanov-and-co/do-scheduler

The one owner of a Durable Object's alarm. An object has one alarm; the scheduler keeps tasks by name and ref in a table
it creates itself, runs each once or on a cron expression, runs the due ones when the alarm fires unless its breaker
holds them, retries failures with backoff, and calls `setAlarm()` only when the alarm's time may change. It stops on its
own an alarm loop that wakes the object more than `maxWakesPerHour` times an hour while it stays awake, has a pause
switch, and reports a spend-limit block as a typed error.

At runtime it depends only on [`cron-parser`](https://www.npmjs.com/package/cron-parser) and its `luxon`
dependency, both MIT. It imports the parser's own module, not the package root, whose crontab-file parser requires
`fs`, so a host's bundle loads no Node built-in; a boundary test bundles the package as Wrangler does and fails on
any. Its types are the Workers types (`DurableObjectState`,
`SqlStorage`), which the host gets from `@cloudflare/workers-types` or `wrangler types`. It runs in workerd only,
never on Node or Hermes.

Every sentence in this README about the alarm, a wake, a run's end, a start, a reset or a guard describes calls whose
storage reads and writes succeed, apart from any failure it names.

## API

Create the scheduler once, in the object's constructor, await its `start()` there after the object's migrations, call
`rearmIfPending()` first in every other entry point, and delegate `alarm()` to it:

```ts
import { DurableObject } from 'cloudflare:workers';
import { createScheduler } from '@galanov-and-co/do-scheduler';

export class Room extends DurableObject<Env> {
  private readonly scheduler;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.scheduler = createScheduler(
      ctx,
      {
        expireInvite: { run: ({ ref }) => this.expireInvite(ref) },
        sendDigest: {
          attempts: 5,
          run: () => this.sendDigest(),
          giveUp: ({ error }) => this.recordDigestFailure(error),
        },
      },
      { className: 'Room', version: env.CF_VERSION_METADATA, paused: env.SCHEDULER_PAUSED },
    );
    void ctx.blockConcurrencyWhile(async () => {
      // The object's own migrations run first.
      await this.scheduler.start();
    });
  }

  async setUp(): Promise<void> {
    await this.scheduler.rearmIfPending();
    // Once, when the object is set up: daily, at one minute between 03:00 and 03:29 UTC of this object's own.
    await this.scheduler.scheduleTask('sendDigest', { cron: 'H(0-29) 3 * * *' });
  }

  async invite(id: string): Promise<void> {
    await this.scheduler.rearmIfPending();
    // ...
    await this.scheduler.scheduleTask('expireInvite', { ref: id, at: Date.now() + 86_400_000 });
  }

  async revoke(id: string): Promise<void> {
    await this.scheduler.rearmIfPending();
    await this.scheduler.cancelTask('expireInvite', { ref: id });
  }

  override async alarm(): Promise<void> {
    await this.scheduler.alarm();
  }
}
```

| Call | Does |
|---|---|
| `createScheduler(ctx, tasks, options?)` | Registers each task's handler by name. Touches no storage; refuses an object without SQLite storage (`ctx.storage.sql` and `ctx.storage.kv`). Options: `maxWakesPerHour`, `className`, `version`, `paused` ([Guards](#guards)). |
| `scheduleTask(name, { ref?, at })` | Runs the task once at `at`, a whole number of Unix ms. One task per name and ref: scheduling again replaces it and resets its attempts. |
| `scheduleTask(name, { ref?, cron })` | Runs the task on `cron`, a five-field UTC expression ([Repeating tasks](#repeating-tasks)), from its first match after now. Never with `at` as well. |
| `cancelTask(name, { ref? }?)` | Removes the task, if there is one. |
| `readTask(name, { ref? }?)` | Reads the task: `{ cron, dueAt, attempts }`, or `null` when there is none ([Reading a task](#reading-a-task)). Writes nothing. |
| `alarm()` | Runs up to 50 due tasks, as [the guard](#what-the-guard-allows) allows. Never throws: the platform retries a throwing alarm, each retry a wake of its own. |
| `start()` | Awaited in the constructor's `blockConcurrencyWhile`, after the migrations. Clears a trip from another version and resolves to whether it marked a re-arm. Sets no alarm, creates no table, never throws. |
| `rearmIfPending()` | Called first by `fetch`, every RPC method and the WebSocket handlers, never by `alarm()`. Performs a marked re-arm and resolves to whether it found the mark. Never throws. |
| `rearmPending` | Read-only and synchronous: whether a re-arm is marked. |
| `status()` | Reads the next alarm, the failed tasks, the tasks being retried, the pause and the trip. Writes nothing. Rejects while the trip cannot be read. |
| `resetBreaker()` | Clears a trip whose cause was data, and re-arms as [the guard](#what-the-guard-allows) allows. On an object whose trip reads as clear, after storage calls that all succeeded, it writes nothing. |

- A name not in `tasks` does not compile, and is refused at run time.
- `ref` is text naming the row the task is for; leave it out for an object-wide task. A row carries no payload: the
  handler reads its data from the row `ref` names.
- A task is `{ run, attempts?, giveUp? }`. `run` gets `{ ref, attempt }`; a throw or a rejection is a failed attempt.
  `attempts` defaults to 3. `giveUp` runs once after the last failed attempt; [a run](#a-run) says when it may not.

## Repeating tasks

`cron` is a five-field expression, minute hour day-of-month month day-of-week, read in UTC: a repeating task runs at
most once a minute. `cron-parser` parses it; the scheduler refuses an expression with a seconds field, a predefined
one such as `@daily`, and one the parser rejects, each with a `TypeError` before anything is written.

A field written `H` takes a value of its own per object, so many objects do not run a task in the same minute. The
scheduler always seeds `H` with the object's id, the task's name and its ref, so one object's task gets the same time
on every wake, and another object's the same task most likely a different one:

| Expression | Runs |
|---|---|
| `H/5 * * * *` | Every 5 minutes, at this object's offset |
| `H(0-29) 3 * * *` | Daily, at one minute between 03:00 and 03:29 |
| `0 0 1 * *` | At 00:00 on the 1st of each month, the same time everywhere |

Use `H` unless the task must run at an exact time; it matters most for a task that calls an outside service. There is
no jitter option of its own: the spread shows in the expression.

A repeating task is scheduled once. Scheduling it again replaces it, like any task: it moves to the first match after
now, so a match that is due but has not yet run is skipped, and clears its attempts and `failed_at`, which hides a task
that keeps failing. Each call writes 2 rows.

## A run

When the alarm fires, the scheduler reads the due tasks in due order, a batch at a time, until none is due or the wake
has run 50 handlers, and the run's end then arms the alarm at once for the rest, each as [the
guard](#what-the-guard-allows) allows. For each:

1. It writes the task's attempt number and its next try, and waits for the write to commit, before the handler runs.
   A handler that resets the object therefore cannot loop: the retried alarm finds the task not yet due. A row that
   an earlier handler or a concurrent call cancelled since the read does not run, and one scheduled again runs in
   this run only if it is due.
2. A success deletes a task that runs once, or moves a repeating one to its first match after now and clears its
   attempts and `failed_at`, only if the row still holds what step 1 wrote. Scheduling resets a row's attempts, so a
   task scheduled again during its run is kept, even for the very time step 1 wrote. A repeating task's next time is
   the first match after the run, so the matches it missed while the object slept, or while its alarm waited, run as
   one.
3. A failure waits for its next try: 1 minute after the first attempt, then 2, doubling, so the default three tries
   run at the due time and 1 and 3 minutes later. The last attempt's write marks the row failed ahead of the run
   (`failed_at`); a task that runs once loses its `due_at`, and a success still deletes it. A repeating task keeps
   its first match after the start of that attempt, where it starts again at attempt 1; its `failed_at` stays until
   a success clears it. After the last failure `giveUp` runs and the failure is
   logged. A failed attempt of a task scheduled again or cancelled during it neither retries nor gives up: the new
   schedule, or the cancel, stands. `giveUp` and its `scheduler_task_gave_up` line are best effort: either may be missing
   if the object dies during the last attempt or storage fails right after it, so read failed rows from `status()`.
4. A row whose task name the code no longer registers is marked failed and logged, rather than waking the object
   forever. So is a repeating row whose expression no longer parses: it gets `failed_at` and no `due_at`.

A handler that schedules its own task again for a time already past runs once in this run; the run's end arms the alarm
for it as the guard allows, so it runs again in a later wake. A new ref a handler schedules for now or earlier runs in
the same wake unless the wake reaches 50 handlers first, so a chain of them is counted wake by wake. Fifty rows that
each schedule themselves again into the past fill every wake, so a row due after them waits while the breaker counts
that loop. The handler's own writes are not in a transaction with the row's update, so a task may run twice: write
handlers to be safe to repeat.

## The alarm

These bullets state what the scheduler does when [the guard](#what-the-guard-allows) allows it to arm.

- Outside a run, each `scheduleTask()` and `cancelTask()` reads the alarm's time and the earliest `due_at`, one row each,
  and remembers neither: a call made in a `ctx.storage.transaction()` that is rolled back takes its alarm with it, and
  the next call sees that. `status()` reads the alarm's time too, and so does `start()` unless paused or tripped.
- In normal operation the alarm holds the earliest `due_at` while a row is armed, and is unset when none is. Among what
  can leave it earlier, later or unset: a moved or cancelled task, a pause, a trip, a restart, a run in progress and a
  storage failure (the bullets below and [the guard](#what-the-guard-allows)).
- Outside a run, `scheduleTask()` and `cancelTask()` set the alarm when the earliest `due_at` is before it, and
  `cancelTask()` also when its row held the alarm's time. So moving the task that holds the alarm's time to a later time
  leaves the alarm where it was, and that wake finds nothing due.
- While a run is in progress, no `scheduleTask()` or `cancelTask()`, from a handler or a concurrent call, touches the
  alarm. The run ends by setting the alarm to the earliest `due_at`, or deleting it.
- A `scheduleTask()` or `cancelTask()` outside a run that finds no alarm while rows are armed sets it to the earliest
  `due_at`, as after something else deleted the alarm.
- A call that finds the alarm written while it read the time reads it again, so concurrent calls leave it at the earliest
  of them.
- The run's end starts its write, then lets calls read the time it set while that write is under way, so a
  `scheduleTask()` that lands then, such as one a handler started without awaiting it, still arms its row. When the
  run's write fails, the failure is logged and the run ends normally.

So the object's code never calls `setAlarm()` or defines its own timers, and calls `deleteAlarm()` only to erase the
object ([What the host does](#what-the-host-does)): the scheduler owns them.

## Guards

### What the guard allows

Each `scheduleTask()`, `cancelTask()` and re-arm, and each wake's end, asks the guard when it acts, again after any
alarm read, so a trip read that recovers acts on what it finds. The one failure a cell states is the trip read the retry
row is about. Any other failed storage read or write makes a `scheduleTask()`, `cancelTask()` or `resetBreaker()` throw,
and after one the alarm can be early, late or unset. The first row that matches decides:

| State | Guard | A `scheduleTask()`, `cancelTask()` or re-arm | A wake's end | A wake's due tasks, decided at the wake's start |
|---|---|---|---|---|
| Paused | `stop` | Sets nothing | Deletes the alarm | Up to 50, none if the trip is set or cannot be read |
| Tripped | `stop` | Sets nothing; `resetBreaker()` clears the trip, then acts on the rows below | Deletes the alarm | None |
| Trip cannot be read | `retry` | With a row armed, sets the alarm one minute out unless it is set no later | With a row armed, sets it one minute out; else deletes it | None |
| Otherwise | `arm` | As [the alarm](#the-alarm) states | The earliest `due_at`, or deletes it ([the alarm](#the-alarm)) | Up to 50 |

### The breaker

The scheduler counts its object's alarm wakes over the last hour, in memory, at no write. The wake past
`maxWakesPerHour` (1,000 by default) trips it: that run finishes, logs one
`scheduler_breaker_tripped` event, and writes one KV key, `__scheduled_task.breaker`, holding the time and the `id`,
`tag` and `timestamp` of the `version` option. It never throws. The key outlasts hibernation and eviction; the count
does not, so only a loop that keeps the object awake trips it.

While tripped, a wake runs no task, and a `scheduleTask()` from any code writes its row and arms nothing ([the
guard](#what-the-guard-allows)), so no loop restarts itself, through a queue, another Worker or an RPC back into the
object included. Every task waits until the trip clears. When the wake that trips also empties the object's storage, the
key goes and the trip stays in memory: tasks wait until the object's next start or a `resetBreaker()`.

A class whose correct work outgrew its limit passes a higher `maxWakesPerHour` in a deploy, which also clears its trips.
A backlog counts one wake per 50 tasks it runs.

**What clears a trip.** Clearing deletes the key, resets the count and re-arms as the guard allows, so a loop still
broken trips again.

- **A start under another version:** its `version.id` is not empty and differs from the `id` the trip recorded. Ids are
  compared, never timestamps, so a rollback clears a trip too. Any new version counts, a vars-only deploy from the
  dashboard included. A start under the same `id`, as after eviction, keeps the trip.
- **`resetBreaker()`:** for a trip whose cause was data, not code.
- **Never on start:** a trip recorded with no `id`, or a start with no `version` or an empty `id`. A missing version
  metadata binding, or a host that does not pass `version`, gives no `id`.
- **Local dev:** `wrangler dev` gives a fresh random `id` on every start and reload, so a restart clears every trip.
- **A gradual deployment:** each object runs one version until the next deployment, so it clears a trip once, when it
  first starts under the new version, and objects still on the old version keep theirs. Raising a version's percentage keeps
  the objects already on it when each deployment lists its versions in the same order as the previous one, and moves
  others onto it; lowering it moves objects back. Each move clears a trip once more.
- **A trip that cannot be read:** the object cannot tell it is not tripped, so the guard's `retry` row holds its tasks
  and keeps a wake; where that row applies, each wake reads the key again, at a cost of at most one
  wake a minute. `resetBreaker()` needs no read: it deletes the key and re-arms as the guard allows. `status()`
  rejects, because it cannot report no trip for a key it could not read.

### The pause

`paused` takes the host's env var as it stands. Left out, `null`, `false` and empty text do not pause; any other value
does, `"0"`, `"false"` and the numbers 1 and 0 included. Clear the pause by removing the var. While paused, the guard's
first row applies; the due tasks a paused wake leaves wait for the start after the pause clears.

### The start and the re-arm

An alarm that a pause or a trip left unset or late comes back on the next call, from its product's
traffic or its sweep, that starts the object, as [the guard](#what-the-guard-allows) allows. On an instance already
running, the alarm a trip left unset comes back through `resetBreaker()`, as the guard allows. `start()` never sets the
alarm itself, because an alarm-woken constructor can read `getAlarm()` as null with its alarm about to run: it marks the
re-arm in memory when it finds a row armed, the scheduler neither tripped nor paused, and the alarm unset, or still
ahead and later than the earliest `due_at`.

`alarm()` drops the mark as it begins, since its run's end sets or deletes the alarm. Every other entry point calls
`rearmIfPending()` first; it clears the mark before its first `await` and re-arms as the guard allows. A call that lands
after an alarm wake's start and before `alarm()` begins may perform the re-arm, and the run's end then sets the alarm
again as the guard allows, so that wake can make two `setAlarm` calls.

### Spend limits

The message "Exceeded the account's spending cap for Durable Objects", from `setAlarm()` or SQL, becomes a typed
`SpendLimitError`, logged once as `scheduler_spend_limit`. `scheduleTask()`, `cancelTask()`, `readTask()`, `status()` and
`resetBreaker()` throw it. `start()`, `rearmIfPending()` and `alarm()` log it and do not throw. A `resetBreaker()` whose re-arm failed is
retried by the next `resetBreaker()` on that instance.

### Status and the sweep line

`status()` returns `nextAlarm`, `paused`, `trip` (its time and version, or `null`), `failedTaskCount` (counted up to 1,000,
so 1,000 means 1,000 or more), `failedTasks` (the oldest 100) and `retryingTasks`: up to 100 tasks, soonest first, that
were tried at least once and wait for their next try, each with its `attempts` and `dueAt`. A task on its first try at
that moment is among them; a repeating task that gave up at an earlier match stays in `failedTasks` instead. The read
looks through the 1,000 armed tasks due soonest. `status()` only reads, and never runs the daily step.

`logSweepSummary(className, statuses, fields?)` is a plain function, importable with no Durable Object context. A product's
periodic sweep calls it once per class with that class's `status()` results, and it logs one `do_sweep_summary` line with
`class`, `objects`, `tripped` and `failedTasks`, however many objects there are. `failedTasks` sums the objects' counts, so
it is a lower bound when any object is at 1,000. `fields` adds a product's own fields to the line; one with the name of
a field of the line is ignored. A Worker that imports nothing else has only this function in its bundle: the package says
that it does nothing on import (`sideEffects`), so a bundler leaves the scheduler and `cron-parser` out.

## Reading a task

`readTask(name, { ref? })` resolves to the task scheduled under that name and ref as `{ cron, dueAt, attempts }`: `cron`
is its expression, `null` for a task that runs once; `dueAt` its next run in Unix ms, `null` for a task that gave up and
has no next run; and `attempts` how often it was tried, 0 for one that waits for its first try. There is no call that
changes a task: `scheduleTask()` replaces it, which also gives an untried task an earlier time. It resolves to `null`
when there is no such task, and on an object without the table. A product reads its tasks through it and never queries
the table itself: it reads through the same path as `cancelTask()`, so a table at an older version is brought up to date
first. It never creates the table, sets no alarm and never runs the daily step, and refuses a name and a ref as
`cancelTask()` does.

## The table

The scheduler owns one table, `__scheduled_task`, in the object's SQLite storage. The host's migrations never hold
it, and the host prepares nothing.

| Column | |
|---|---|
| `task`, `ref` | The primary key; `ref` is `''` for an object-wide task |
| `due_at` | Unix ms of the next run; null once a task that runs once has failed |
| `cron` | A repeating task's expression; null for a task that runs once |
| `attempts` | The attempt number last written; `scheduleTask()` and a repeating task's success reset it to 0 |
| `failed_at` | When the task gave up; a repeating task's success clears it |
| `created_at`, `updated_at` | Unix ms |

It is `STRICT` and `WITHOUT ROWID`. Besides its key it has three partial indexes: `__scheduled_task_by_due_at` holds only
armed rows and serves the due read and the earliest-due read; `__scheduled_task_by_failed_at` holds only failed rows
and serves the failed count and list; `__scheduled_task_ended_by_failed_at` holds only failed rows with no next run and
serves their deletion.

- **Created by `scheduleTask()` only**, when there is none. Each call asks SQLite's own schema whether the table is
  there, which reads no row, and remembers nothing: a transaction rolled back takes a new table with it, and a task's
  handler may call `deleteAll()`, which ends the run with no error. A `cancelTask()`, a `readTask()` or an alarm on an
  object without the table creates nothing and writes nothing, so an object that never schedules stays empty.
- **Upgraded by the package.** The table's version is a key in the object's synchronous KV store
  (`ctx.storage.kv`), `__scheduled_task.version`; no key means the first version. The package's list of table steps
  runs at an access that finds the table, `status()` excepted, each step once per object.
- **The daily failed-task step** rides on wakes that happen anyway: the end of an alarm run, a `scheduleTask()` or a
  `cancelTask()`, at most once a day per object (its last run is the KV key `__scheduled_task.failed_checked_at`). It
  counts the failed rows up to 1,000, logs the oldest 100 as one `scheduler_failed_tasks` line, and deletes up to 1,000
  of the oldest failed rows that hold no next run and failed more than 30 days ago. A step that deleted a full 1,000
  stores no time, so the next of those calls runs it again, log line included, until the backlog is gone. It never
  sets the alarm and never creates the table.

## Costs

Rows written, as each statement's `rowsWritten` reports them under workerd:

| Operation | Rows written |
|---|---|
| Schedule a task that runs once, or schedule it again | 2 (the row and its index row) |
| Fire it and delete it | 3 (the write-ahead update: the row and its index row; the delete: 1); 4 on its last attempt |
| Schedule a repeating task | 2, as a task that runs once |
| Fire a repeating task | 4 (the write-ahead update and the move to the next match: the row and its index row each) |
| A write-ahead that keeps a row armed and sets or keeps `failed_at` | 3 rather than 2, so a repeating task with `attempts: 1` costs 5 for a firing that succeeds and 3 for one that fails |
| The last write-ahead of a task that runs once | 3 |
| Each `setAlarm()` | 1, billed as a row written; made only when the alarm's time may change |
| Creating the table | Once per object, at its first `scheduleTask()`, with one KV write (the daily step's first time) |
| The daily step | One KV write, none after a full batch, plus one row per row deleted, at most 1,000 a step |

Reads: each `scheduleTask()` and `cancelTask()` outside a run reads the alarm and the earliest `due_at`, one row each;
`status()` reads the alarm, and so does `start()` unless paused or tripped. The check for the table reads no
row. A start that finds the alarm unset or still ahead then also reads one row per entry in the object's SQLite schema
and, if the scheduler's table exists, one more: 7 SQL rows on the test fixture. The failed count and list read 1,100 rows at 1,000 failed rows and the same at 5,000; rows
that are only armed add no read there, and up to 1,000 of them to `status()`'s look for tasks being retried. When the
oldest failed row is past 30 days, the daily step also deletes: a full batch read 5,000 rows, and a delete that found
only rows with a next run read 4.

## Logs

Lines have the edge shape `{ event, level, ...fields }`:

| Event | Level | When |
|---|---|---|
| `scheduler_task_failed` | warn | An attempt failed and another follows (`nextTry`); no `nextTry` when the task was scheduled again or cancelled during the attempt |
| `scheduler_task_gave_up` | error | The last attempt failed; best effort, see [a run](#a-run) |
| `scheduler_give_up_failed` | error | A `giveUp` step threw |
| `scheduler_task_unknown` | error | A due row names a task the code does not register |
| `scheduler_cron_invalid` | error | A repeating row's expression no longer parses: `cron` and the parser's `error`; the row stops |
| `scheduler_failed_tasks` | warn | The daily step found failed tasks: `count` (up to 1,000), `oldestFailedAt`, and `tasks`, the oldest 100 as JSON text of `[task, ref]` pairs |
| `scheduler_run_failed` | error | A scheduler step hit a storage error: `operation` names the step |
| `scheduler_breaker_tripped` | error | The breaker tripped, once per trip: `class`, `objectId`, `wakesInHour` |
| `scheduler_spend_limit` | error | A spend-limit block stopped a step: `operation` |
| `do_sweep_summary` | info | `logSweepSummary()`, once per class: `class`, `objects`, `tripped`, `failedTasks` |

Lines go through `console`, not `@galanov-and-co/workers-logging`.

## What the host does

- Creates the scheduler in its constructor, awaits `start()` in `blockConcurrencyWhile`, and delegates `alarm()` to it.
- Calls `rearmIfPending()` first in `fetch`, each RPC method and the WebSocket handlers.
- Passes `className`, `version` from its version metadata binding, and `paused` from its env var.
- Never calls `setAlarm()` itself, and calls `deleteAlarm()` only when it erases the object, just before `deleteAll()`.
- After that erase, replaces the scheduler with a fresh one, so the new scheduler finds no table. A stray alarm that
  reaches the erased object finds none and ends with no alarm.

## Development

The tests run inside workerd under `@cloudflare/vitest-plugin`, beside the fixture worker in `test/fixture/`, whose one
Durable Object class creates a scheduler. `pnpm test` type-checks (the type test in `test/types/` among it) and runs
them with coverage at 90%. Then a Node suite in `test/boundary/` bundles the package with esbuild, as Wrangler does,
and fails on any Node built-in the bundle reaches, and on a cron parser in the bundle of a Worker that only logs the sweep
line.

```bash
pnpm quality:local
```

The fixture also runs under `wrangler dev --config test/fixture/wrangler.toml`: `GET /schedule?in=10000` schedules a
task 10 seconds out, which logs `fixture_task_ran` when it fires, and returns the alarm's time;
`GET /schedule-cron?ref=<ref>&cron=<expression>` schedules the same task repeating; `GET /alarm` reads the alarm and
the tasks that ran; `GET /status` reads `status()`; `GET /reset` calls `resetBreaker()`; `GET /every-second` starts a task that schedules itself every second. `--var SCHEDULER_MAX_WAKES:5` sets a low limit and `--var SCHEDULER_PAUSED:1` pauses. `?object=<name>` picks the
object, `practical` by default.
