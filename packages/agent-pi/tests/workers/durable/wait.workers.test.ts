// The wait on a Worker (4.5): a Durable Object at compatibility date 2026-02-24 answers its request at once, then
// waits more than three minutes on an image job of the edge build, with a Pi run beside it, while a heartbeat alarm
// keeps an event due every HEARTBEAT_MS. fal is the scripted one of fal-script.ts, which logs every request on the
// Node clock. The test never calls the object during the wait, since a request would itself keep the object in
// memory: it waits on the script's log, and reads the object only once the object has reported the wait's end.
//
// Two objects beside it say what the counter measures in this `workerd`. One with nothing pending is constructed
// again within 12 s, so the counter does count a construction. One that waits on a timer alone for 30 s, with no
// heartbeat, is not: locally a pending timer keeps an object in memory at this date. In production it does not
// before 2026-10-01 (the Durable Object lifecycle docs), which is what the heartbeat is for; this `workerd` cannot
// show that case, and the test records that it cannot.
import { env } from 'cloudflare:workers';
import type { DurableObjectNamespace } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { NOTE, OUTPUT_PNG, UNIT_PRICE, type ScenarioLog, type Step } from './script.js';
import { HEARTBEAT_MS, type Start, type State } from './worker.js';

const WAITER = env['WAITER'] as DurableObjectNamespace;
const SCRIPT = 'https://fal-script.test';
/** How long after its submit the scripted job reads COMPLETED: past three minutes after the response. */
const READY_MS = 185_000;
/** The run's second model reply is held this long, so the run goes on across the first alarms. */
const CHAT_HOLD_MS = 12_000;
/** The longest wait of the poll schedule: 1, 2, 4 and 8 s, then this. */
const POLL_CAP_MS = 10_000;
/**
 * What the script's clock may differ from one poll to the next by: it stamps a poll when the Node side has read
 * it, so a poll read late shortens the gap after it by as much.
 */
const CLOCK_SLACK_MS = 500;

const stub = (name: string): ReturnType<DurableObjectNamespace['get']> =>
  WAITER.get(WAITER.idFromName(name));

async function control(path: string, body?: object): Promise<ScenarioLog> {
  const response = await fetch(
    `${SCRIPT}${path}`,
    body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as ScenarioLog;
}

async function start(body: Start): Promise<{ runId: string; instance: string; ms: number }> {
  const at = Date.now();
  const response = await stub(body.scenario).fetch('https://waiter/start', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const started = (await response.json()) as { runId: string; instance: string };
  return { ...started, ms: Date.now() - at };
}

const state = async (name: string): Promise<State> =>
  (await (await stub(name).fetch('https://waiter/state')).json()) as State;

/** The scenario's log once it has `report`, waiting on the script up to `ms`, a minute per request. */
async function until(name: string, report: string, ms: number): Promise<ScenarioLog> {
  const end = Date.now() + ms;
  for (;;) {
    const left = Math.max(0, Math.min(60_000, end - Date.now()));
    const log = await control(`/until?name=${name}&report=${report}&ms=${String(left)}`);
    if (log.reports.some((entry) => entry['report'] === report)) return log;
    if (Date.now() >= end)
      throw new Error(`no ${report} report for ${name}: ${JSON.stringify(log)}`);
  }
}

const reportOf = (log: ScenarioLog, report: string): Record<string, unknown> & { at: number } => {
  const found = log.reports.find((entry) => entry['report'] === report);
  if (found === undefined) throw new Error(`no ${report} report in ${JSON.stringify(log.reports)}`);
  return found;
};

const count = (log: ScenarioLog): Partial<Record<Step, number>> => {
  const counted: Partial<Record<Step, number>> = {};
  for (const request of log.requests) counted[request.step] = (counted[request.step] ?? 0) + 1;
  return counted;
};

describe('a Durable Object at 2026-02-24 that answers at once, then waits on a job', () => {
  it('waits past three minutes on the scripted queue, constructed once, a Pi run going on across alarms', async () => {
    // The first request to the namespace loads the module; the wait's own request is timed warm.
    expect((await state('warm')).constructed).toBe(1);
    await control('/scenario', { name: 'wait', readyMs: READY_MS, chatHoldMs: CHAT_HOLD_MS });
    await control('/scenario', { name: 'timer' });

    const started = await start({ scenario: 'wait', heartbeat: true, run: true });
    const { marks } = await control('/mark', { name: 'wait', mark: 'responded' });
    const responded = marks['responded']!;
    const timer = await start({ scenario: 'timer', heartbeat: false, run: false, sleepMs: 30_000 });
    const idle = await state('idle');

    // The two objects beside the wait. The idle one, read after 12 s with nothing pending, is a new instance.
    const timed = await until('timer', 'waited', 60_000);
    expect(reportOf(timed, 'waited')).toMatchObject({ instance: timer.instance, constructed: 1 });
    expect(await state('timer')).toMatchObject({ instance: timer.instance, constructed: 1 });
    const again = await state('idle');
    expect(Date.now() - responded).toBeGreaterThanOrEqual(12_000);
    expect(idle.constructed).toBe(1);
    expect(again.constructed).toBe(2);
    expect(again.instance).not.toBe(idle.instance);

    const log = await until('wait', 'waited', READY_MS + 120_000);
    const after = await state('wait');
    const alarm = reportOf(log, 'alarm');
    const run = reportOf(log, 'run');
    const waited = reportOf(log, 'waited');
    const firstFal = Math.min(...log.requests.map((request) => request.at));
    const polls = log.requests.filter((request) => request.step === 'status');

    // The response came at once: after the start was sent, the work's first request came no sooner, and the
    // response was back before the job's second poll, which the work makes a second after its first. Both are read
    // on the script's clock against the work's own steps, so a slow machine slows the two sides alike.
    expect(firstFal).toBeGreaterThanOrEqual(responded - started.ms);
    expect(responded).toBeLessThan(polls[1]!.at);

    // The job, waited for past three minutes after the response, and its file downloaded at the end.
    expect(waited).toMatchObject({
      status: 'finished',
      cost: { usd: UNIT_PRICE, source: 'estimated' },
      bytes: OUTPUT_PNG,
    });
    expect(waited.at - responded).toBeGreaterThanOrEqual(180_000);

    // The run: its first alarm read the note it had written; it ended after that alarm, having read the note back.
    expect(alarm).toMatchObject({ folder: true, note: NOTE });
    expect(run).toMatchObject({ last: { type: 'done', text: 'noted' }, folder: true, note: NOTE });
    expect(run.at).toBeGreaterThan(alarm.at);
    const chats = log.requests.filter((request) => request.step === 'chat');
    expect(chats).toHaveLength(3);
    expect(chats[2]!.at - chats[1]!.at).toBeGreaterThanOrEqual(CHAT_HOLD_MS - 1000);
    expect(JSON.stringify(chats[2]!.body)).toContain(NOTE);

    // D17 (2): the run folder under /tmp outlives the request that made it, in this `workerd`. The work the first
    // request started reads it again after the wait, its first alarm read it, and so does a later request.
    expect(waited).toMatchObject({ folder: true, note: NOTE });
    expect(after.folder).toBe(true);

    // One instance throughout: the one that answered, counted once in its storage, its heartbeat armed all along.
    expect(waited).toMatchObject({ instance: started.instance, constructed: 1 });
    expect(after).toMatchObject({ instance: started.instance, constructed: 1 });
    // The heartbeat, read as the polls are: each alarm against the one before it, the first against the start. A late
    // alarm arms the next one late, so a slow machine only lengthens a gap: none shorter than HEARTBEAT_MS, none
    // missed by a whole interval, and the last within one of the wait's end, so it never stopped while the job was due.
    expect(after.alarmAt).toHaveLength(after.alarms);
    const beats = [responded - started.ms, ...after.alarmAt];
    const beatGaps = beats.slice(1).map((at, index) => at - beats[index]!);
    expect(Math.min(...beatGaps)).toBeGreaterThan(HEARTBEAT_MS - CLOCK_SLACK_MS);
    expect(Math.max(...beatGaps)).toBeLessThan(2 * HEARTBEAT_MS);
    expect(waited.at - Math.max(...after.alarmAt)).toBeLessThan(2 * HEARTBEAT_MS);

    // Every subrequest the wait made: the upload, the sign, the submit, the polls on the schedule, the result, the
    // price and the download, and the run's three model requests. Three reports to the script come beside them.
    const steps = count(log);
    const { status = 0, ...rest } = steps;
    expect(rest).toEqual({
      initiate: 1,
      upload: 1,
      sign: 1,
      submit: 1,
      result: 1,
      pricing: 1,
      download: 1,
      chat: 3,
    });
    // 1, 2, 4 and 8 s apart, then every 10 s until the job reads COMPLETED 185 s after its submit.
    expect(status).toBeGreaterThanOrEqual(20);
    expect(status).toBeLessThanOrEqual(24);
    // Each gap against the wait the schedule asks for before that poll. A loaded machine only ever adds to a gap,
    // by the poll's round trip and a late timer, so the checks read the schedule from the gaps without a bound on
    // that delay: no gap shorter than its wait; the fastest of the gaps at the cap is the cap; and no poll held up
    // by a whole interval, which the held model reply would do if the wait could not go on beside the run.
    const gaps = polls.slice(1).map((poll, at) => poll.at - polls[at]!.at);
    const waits = gaps.map((_, at) => Math.min(1000 * 2 ** at, POLL_CAP_MS));
    const late = gaps.map((gap, at) => gap - waits[at]!);
    expect(Math.min(...late)).toBeGreaterThan(-CLOCK_SLACK_MS);
    expect(Math.min(...gaps.slice(4))).toBeLessThan(POLL_CAP_MS + CLOCK_SLACK_MS);
    expect(Math.max(...late)).toBeLessThan(POLL_CAP_MS);
    expect(
      polls.filter((poll) => poll.at > chats[1]!.at && poll.at < chats[2]!.at),
    ).not.toHaveLength(0);
    expect(log.requests.length + log.reports.length).toBeLessThanOrEqual(50);

    console.log(
      JSON.stringify({
        responseMs: started.ms,
        pollLateMs: late,
        waitedMs: waited.at - responded,
        constructed: after.constructed,
        alarms: after.alarms,
        alarmLateMs: after.alarmAt.map(
          (at, index) => at - [responded - started.ms, ...after.alarmAt][index]! - HEARTBEAT_MS,
        ),
        subrequests: {
          ...steps,
          reports: log.reports.length,
          total: log.requests.length + log.reports.length,
        },
        tmp: {
          alarm: alarm['folder'],
          run: run['folder'],
          afterWait: waited['folder'],
          laterRequest: after.folder,
        },
      }),
    );
  });
});
