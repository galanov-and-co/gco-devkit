/**
 * UNIT (integration-shaped) — `main()` driven end to end against a LOCAL `node:http`
 * stub that plays both the npm registry and the GitHub REST API.
 *
 * WHY A STUB AND NOT A MOCK. The claim under test is not "the right function was
 * called", it is "the run made exactly these HTTP requests and no others" — which is a
 * property of the wire, not of the call graph. Every assertion below reads the stub's
 * RECORDED REQUEST LOG. A mocked `fetch` asserting on call counts would pass just as
 * happily against a `main()` that built the right requests and sent none of them.
 *
 * IDEMPOTENCY IS THE HEADLINE. `main()` is driven TWICE over one state: the first pass
 * must make exactly one POST, and the second must make ZERO writes. A daily job with
 * nothing new to say that nonetheless PATCHes its own issue every morning is a job
 * people mute, and muting it is indistinguishable from the schedule dying.
 *
 * NO NETWORK. The stub listens on 127.0.0.1 on an ephemeral port, and the registry base
 * is rewritten by an INJECTED `fetch` rather than by an environment variable — the
 * script deliberately exposes no registry or clock injection point in production
 * (`dry-run` is the only production instrument, and it can only make the job do less).
 *
 * EVERY TIME-DEPENDENT VALUE IS AN EXPLICIT INSTANT. `now` is injected; there is no
 * "today" anywhere in this file. See `devkit-expo-adoptable.unit.test.ts` for the
 * registry-measurement provenance behind the three boundaries.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PACKAGE_ROOT } from '../harness/devkit-root.js';
import { expoAdoptable } from '../harness/expo-adoptable.js';

const FIXTURES = path.join(PACKAGE_ROOT, 'acceptance/fixtures/expo-adoptable');

/** `expo@57.0.13` published + 8 days: the instant the notifier first has something to say. */
const V13_ADOPTABLE_MS = Date.parse('2026-08-22T14:25:27.591Z');
/** `expo@57.0.15` published + 8 days. */
const V15_ADOPTABLE_MS = Date.parse('2026-08-28T10:50:11.540Z');

const WORKSPACE = [
  'catalogs:',
  '  expo:',
  '    # derived from the SDK manifest, never chosen',
  "    expo: '57.0.12'",
  "    expo-router: '~57.0.4'",
  '',
  'minimumReleaseAge: 10080',
  '',
].join('\n');

interface Recorded {
  method: string;
  path: string;
  body: unknown;
}

interface StubIssue {
  number: number;
  state: string;
  title: string;
  body: string;
  labels: string[];
  pull_request?: object;
}

interface Stub {
  server: Server;
  origin: string;
  log: Recorded[];
  issues: StubIssue[];
  comments: { issue: number; body: string }[];
  /** Labels that exist in the fake repository. Empty = the label was never created. */
  labels: Set<string>;
  /** Completed scheduled runs the workflow-runs API reports. */
  runs: { run_started_at: string; conclusion: string }[];
  /** Set to a status code to make the workflow-runs API answer with it instead. */
  runsStatus: number | null;
  packument: string;
}

/**
 * The default log sink. Most rows assert on the WIRE (the stub's request log), not on the
 * console, so the notifier's own output is discarded unless a row asks for it.
 */
const discard: (line: string) => void = () => undefined;

/** Every write this job can make. Anything in the log with one of these methods is a write. */
const WRITE_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

function writes(log: Recorded[]): Recorded[] {
  return log.filter((entry) => WRITE_METHODS.has(entry.method));
}

async function startStub(packument: string): Promise<Stub> {
  const stub: Partial<Stub> = {
    log: [],
    issues: [],
    comments: [],
    labels: new Set(['expo-sdk']),
    runs: [],
    runsStatus: null,
    packument,
  };

  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let parsed: unknown = null;
      if (raw !== '') {
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = raw;
        }
      }
      const url = new URL(request.url ?? '/', 'http://stub');
      stub.log!.push({ method: request.method ?? 'GET', path: url.pathname, body: parsed });
      route(stub as Stub, request.method ?? 'GET', url, parsed, response);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return Object.assign(stub as Stub, { server, origin: `http://127.0.0.1:${port}` });
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function route(
  stub: Stub,
  method: string,
  url: URL,
  body: unknown,
  response: ServerResponse,
): void {
  const route = url.pathname;

  if (route === '/registry/expo') return send(response, 200, stub.packument);

  const labelMatch = /^\/repos\/[^/]+\/[^/]+\/labels\/(.+)$/.exec(route);
  if (labelMatch) {
    return stub.labels.has(decodeURIComponent(labelMatch[1]!))
      ? send(response, 200, { name: decodeURIComponent(labelMatch[1]!) })
      : send(response, 404, { message: 'Not Found' });
  }

  if (/^\/repos\/[^/]+\/[^/]+\/actions\/workflows\/[^/]+\/runs$/.test(route)) {
    if (stub.runsStatus !== null) return send(response, stub.runsStatus, { message: 'nope' });
    return send(response, 200, { workflow_runs: stub.runs });
  }

  if (/^\/repos\/[^/]+\/[^/]+\/issues$/.test(route)) {
    if (method === 'GET') {
      const label = url.searchParams.get('labels');
      return send(
        response,
        200,
        stub.issues.filter((issue) => label === null || issue.labels.includes(label)),
      );
    }
    if (method === 'POST') {
      const payload = body as { title: string; body: string; labels?: string[] };
      const created: StubIssue = {
        number: stub.issues.length + 1,
        state: 'open',
        title: payload.title,
        body: payload.body,
        labels: payload.labels ?? [],
      };
      // GitHub CREATES a missing label as a side effect of issue creation. The stub
      // reproduces that, because it is the exact mechanism the label probe exists to
      // stop — without the probe this line is how the notifier mints the very label it
      // forbids itself from minting.
      for (const label of created.labels) stub.labels.add(label);
      stub.issues.push(created);
      return send(response, 201, created);
    }
  }

  const commentMatch = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/.exec(route);
  if (commentMatch && method === 'POST') {
    stub.comments.push({
      issue: Number(commentMatch[1]),
      body: (body as { body: string }).body,
    });
    return send(response, 201, { id: stub.comments.length });
  }

  const issueMatch = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)$/.exec(route);
  if (issueMatch && method === 'PATCH') {
    const issue = stub.issues.find((candidate) => candidate.number === Number(issueMatch[1]));
    if (!issue) return send(response, 404, { message: 'Not Found' });
    Object.assign(issue, body as object);
    return send(response, 200, issue);
  }

  send(response, 404, { message: `stub: unrouted ${method} ${route}` });
}

describe('the notifier end to end, over a local node:http stub', () => {
  let stub: Stub;
  let workdir: string;

  beforeEach(async () => {
    stub = await startStub(
      await readFile(path.join(FIXTURES, 'expo-packument.trimmed.json'), 'utf8'),
    );
    workdir = await mkdtemp(path.join(tmpdir(), 'expo-adoptable-'));
    await writeFile(path.join(workdir, 'pnpm-workspace.yaml'), WORKSPACE);
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    await rm(workdir, { recursive: true, force: true });
  });

  function env(overrides: Record<string, string> = {}): Record<string, string> {
    return {
      INPUT_WORKSPACE_FILE: 'pnpm-workspace.yaml',
      INPUT_CATALOG_NAME: 'expo',
      INPUT_DRY_RUN: 'false',
      GITHUB_API_URL: stub.origin,
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_REPOSITORY: 'galanov-and-co/nightale',
      GITHUB_TOKEN: 'ghs-stub-token',
      GITHUB_RUN_ID: '1234',
      GITHUB_WORKFLOW_REF:
        'galanov-and-co/nightale/.github/workflows/expo-adoptable.yml@refs/heads/main',
      ...overrides,
    };
  }

  /** The injected fetch. Rewrites the registry constant onto the stub and nothing else. */
  function fetcher(): (url: string | URL, init?: RequestInit) => Promise<Response> {
    return (url: string | URL, init?: RequestInit) => {
      const target =
        String(url) === expoAdoptable.REGISTRY_URL
          ? `${stub.origin}/registry/expo`
          : String(url);
      return globalThis.fetch(target, init);
    };
  }

  async function run(
    overrides: Record<string, string> = {},
    nowMs = V13_ADOPTABLE_MS,
    log: (line: string) => void = discard,
  ): Promise<number> {
    return expoAdoptable.main({
      env: env(overrides),
      fetch: fetcher(),
      log,
      now: () => nowMs,
      sleep: () => Promise.resolve(),
      cwd: workdir,
    });
  }

  it('IDEMPOTENCY — pass one makes exactly one POST, pass two makes zero writes', async () => {
    expect(await run()).toBe(0);

    const first = writes(stub.log);
    expect(first.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'POST /repos/galanov-and-co/nightale/issues',
    ]);
    expect(stub.issues).toHaveLength(1);
    expect(stub.issues[0]!.labels).toEqual(['expo-sdk']);
    expect(stub.issues[0]!.title).toContain('57.0.13');

    const mark = stub.log.length;
    expect(await run()).toBe(0);

    // THE HEADLINE. Not "one fewer write" — ZERO. Read off the wire, from the requests
    // the second pass actually made.
    const second = stub.log.slice(mark);
    expect(writes(second), JSON.stringify(second, null, 2)).toEqual([]);
    expect(stub.issues).toHaveLength(1);
    expect(stub.comments).toHaveLength(0);

    // And the second pass still DID the work: it read the registry, probed the label,
    // listed the issues and checked liveness. A quiet pass is not a skipped pass.
    expect(second.map((entry) => entry.method)).toEqual(['GET', 'GET', 'GET', 'GET']);
  });

  it('stays quiet with zero GitHub writes when nothing is adoptable — the only quiet path', async () => {
    // One millisecond before 57.0.13 matures. The whole run happens; it just has nothing
    // to say, and there is no issue to close.
    expect(await run({}, V13_ADOPTABLE_MS - 1)).toBe(0);
    expect(writes(stub.log)).toEqual([]);
    expect(stub.issues).toEqual([]);
  });

  it('updates the body without commenting when the verdict moves on', async () => {
    expect(await run()).toBe(0);
    const mark = stub.log.length;

    // Six days later 57.0.15 has matured. The verdict changed, so the body is rewritten
    // — but GitHub does not notify on a body edit, and notifying daily is how a notifier
    // becomes noise. Comments happen on exactly three transitions: create, close, reopen.
    expect(await run({}, V15_ADOPTABLE_MS)).toBe(0);
    const second = writes(stub.log.slice(mark));
    expect(second.map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'PATCH /repos/galanov-and-co/nightale/issues/1',
    ]);
    expect(stub.comments).toHaveLength(0);
    expect(stub.issues[0]!.title).toContain('57.0.15');
  });

  it('comments and closes when the pin becomes current again', async () => {
    expect(await run()).toBe(0);
    const mark = stub.log.length;

    // The catalog moved to 57.0.15: nothing newer is mature, so the notice is closed.
    await writeFile(
      path.join(workdir, 'pnpm-workspace.yaml'),
      WORKSPACE.replace("'57.0.12'", "'57.0.15'"),
    );
    expect(await run({}, V15_ADOPTABLE_MS)).toBe(0);

    expect(writes(stub.log.slice(mark)).map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'POST /repos/galanov-and-co/nightale/issues/1/comments',
      'PATCH /repos/galanov-and-co/nightale/issues/1',
    ]);
    expect(stub.issues[0]!.state).toBe('closed');
    expect(stub.comments[0]!.body).toContain('current');
  });

  it('honours a human closing the issue — a snooze is not argued with', async () => {
    expect(await run()).toBe(0);
    stub.issues[0]!.state = 'closed'; // a human snoozed it
    const mark = stub.log.length;

    // Same fact, same day: no write. Reopening on the fact a human just dismissed is a
    // bot arguing with a human.
    expect(await run()).toBe(0);
    expect(writes(stub.log.slice(mark))).toEqual([]);
    expect(stub.issues[0]!.state).toBe('closed');

    // A STRICTLY newer patch is a new fact, and it reopens with a comment naming it.
    const mark2 = stub.log.length;
    expect(await run({}, V15_ADOPTABLE_MS)).toBe(0);
    expect(writes(stub.log.slice(mark2)).map((entry) => entry.method)).toEqual(['PATCH', 'POST']);
    expect(stub.issues[0]!.state).toBe('open');
    expect(stub.comments.at(-1)!.body).toContain('57.0.15');
  });

  it('IGNORES a human issue wearing the label instead of destroying it', async () => {
    // The exact issue a human would reach for this label on
    // (`galanov-and-co/nightale#38`, "expo-doctor fails on every PR"). Under label-only
    // identity the run would PATCH its title and body out of existence.
    const humans: StubIssue = {
      number: 1,
      state: 'open',
      title: 'expo-doctor fails on every PR',
      body: 'Since 2026-08-18 `ci / Lint` has been red at the expo-doctor step.',
      labels: ['expo-sdk'],
    };
    stub.issues.push(humans);

    expect(await run()).toBe(0);

    // It was neither adopted nor fatal: a NEW issue was created and #1 is untouched.
    expect(writes(stub.log).map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'POST /repos/galanov-and-co/nightale/issues',
    ]);
    expect(stub.issues[0]).toEqual(humans);
    expect(stub.issues).toHaveLength(2);
  });

  it('drops pull requests out of the labelled list', async () => {
    stub.issues.push({
      number: 1,
      state: 'open',
      title: 'chore(deps): bump expo',
      body: 'a pull request that happens to carry the label',
      labels: ['expo-sdk'],
      pull_request: { url: 'https://api.github.com/…' },
    });
    expect(await run()).toBe(0);
    expect(stub.issues[1]!.title).toContain('57.0.13');
  });

  it('EXIT 2 before any write when the `expo-sdk` label does not exist', async () => {
    stub.labels.delete('expo-sdk');

    expect(await run()).toBe(2);

    // BEFORE ANY WRITE is the load-bearing half. The issue-list lookup cannot tell "no
    // issues carry the label" from "no such label" — both return `[]` — and GitHub
    // creates a missing label as a side effect of issue creation, which the stub
    // reproduces. Without this probe the notifier silently mints the very label it
    // forbids itself from minting.
    expect(writes(stub.log)).toEqual([]);
    expect(stub.issues).toEqual([]);
    expect(stub.labels.has('expo-sdk')).toBe(false);

    // And the probe is its own request, made before the list.
    const paths = stub.log.map((entry) => entry.path);
    expect(paths).toContain('/repos/galanov-and-co/nightale/labels/expo-sdk');
    expect(paths).not.toContain('/repos/galanov-and-co/nightale/issues');
  });

  it('EXIT 2 on a duplicate MARKER match, before any write', async () => {
    expect(await run()).toBe(0);
    // A second notice for the same subject: a state a human could produce by copying the
    // issue. Guessing which one is live could silently orphan the other.
    stub.issues.push({ ...stub.issues[0]!, number: 2 });
    const mark = stub.log.length;

    expect(await run()).toBe(2);
    expect(writes(stub.log.slice(mark))).toEqual([]);
  });

  it('EXIT 2 on an unreadable pin, before it touches GitHub at all', async () => {
    await writeFile(
      path.join(workdir, 'pnpm-workspace.yaml'),
      WORKSPACE.replace("'57.0.12'", "'~57.0.12'"),
    );
    expect(await run()).toBe(2);
    // Not one GitHub request: the precondition failed before the registry was even read.
    expect(stub.log).toEqual([]);
  });

  it('EXIT 2 when the workspace file is missing, naming the resolved absolute path', async () => {
    const lines: string[] = [];
    const code = await expoAdoptable.main({
      env: env({ INPUT_WORKSPACE_FILE: 'nope/pnpm-workspace.yaml' }),
      fetch: fetcher(),
      log: (line: string) => lines.push(line),
      now: () => V13_ADOPTABLE_MS,
      sleep: () => Promise.resolve(),
      cwd: workdir,
    });
    expect(code).toBe(2);
    expect(lines.join('\n')).toContain(path.join(workdir, 'nope/pnpm-workspace.yaml'));
  });

  it('`dry-run` computes the verdict and makes no write', async () => {
    expect(await run({ INPUT_DRY_RUN: 'true' })).toBe(0);
    expect(writes(stub.log)).toEqual([]);
    expect(stub.issues).toEqual([]);
    // It still read everything — a dry run is a real run that declines to write.
    expect(stub.log.map((entry) => entry.method)).toEqual(['GET', 'GET', 'GET', 'GET']);
  });

  it('EXIT 1 when the registry is unreachable, after three attempts', async () => {
    let attempts = 0;
    const code = await expoAdoptable.main({
      env: env(),
      fetch: (url: string | URL, init?: RequestInit) => {
        if (String(url) === expoAdoptable.REGISTRY_URL) {
          attempts += 1;
          return Promise.reject(new Error('ECONNREFUSED'));
        }
        return globalThis.fetch(String(url), init);
      },
      log: discard,
      now: () => V13_ADOPTABLE_MS,
      sleep: () => Promise.resolve(),
      cwd: workdir,
    });
    // Ran, something upstream is wrong — never a silent clean result.
    expect(code).toBe(1);
    expect(attempts).toBe(3);
    expect(stub.log).toEqual([]);
  });

  it('H2 — EXIT 1 on a dead schedule, but only AFTER doing the full job', async () => {
    stub.runs = [
      {
        run_started_at: new Date(V13_ADOPTABLE_MS - 100 * 3_600_000).toISOString(),
        conclusion: 'success',
      },
    ];

    expect(await run()).toBe(1);

    // "Full job FIRST, then exit 1" is the whole point: the verdict is not held hostage
    // to the heartbeat. The issue was created on the same run that reported the schedule
    // as dead.
    expect(writes(stub.log).map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      'POST /repos/galanov-and-co/nightale/issues',
    ]);
    expect(stub.issues).toHaveLength(1);
  });

  it('H2 DOES NOT LATCH — the next run passes on a FAILED scheduled run inside the window', async () => {
    // THE DEFECT THIS ROW EXISTS TO PREVENT, proved end to end. The naive form asks for
    // the newest `status=success` run; the run that just exited 1 is not a success, so
    // every later run also fails — forever — until someone mutes the job. That is the
    // exact outcome H2 exists to prevent.
    stub.runs = [
      {
        run_started_at: new Date(V13_ADOPTABLE_MS - 100 * 3_600_000).toISOString(),
        conclusion: 'success',
      },
    ];
    expect(await run()).toBe(1);

    // Yesterday's scheduler fired and the job FAILED (it is the run above). Liveness is
    // *did the scheduler fire*, not *did the job pass*.
    stub.runs = [
      {
        run_started_at: new Date(V13_ADOPTABLE_MS - 20 * 3_600_000).toISOString(),
        conclusion: 'failure',
      },
    ];
    const lines: string[] = [];
    expect(
      await expoAdoptable.main({
        env: env(),
        fetch: fetcher(),
        log: (line: string) => lines.push(line),
        now: () => V13_ADOPTABLE_MS,
        sleep: () => Promise.resolve(),
        cwd: workdir,
      }),
    ).toBe(0);
    // Exit 0 alone would also be the verdict a success-only filter reaches — it would
    // drop the failed run, see an empty list, and pass through the installation-day
    // branch. The log distinguishes them, so assert on the reason and not the code.
    expect(lines.join('\n')).toContain('H2 liveness: **live** — the newest completed');

    // Same for a CANCELLED run — what `cancel-in-progress: true` produces when a
    // `workflow_dispatch` dry run pre-empts an in-flight scheduled run.
    stub.runs = [
      {
        run_started_at: new Date(V13_ADOPTABLE_MS - 3 * 3_600_000).toISOString(),
        conclusion: 'cancelled',
      },
    ];
    expect(await run()).toBe(0);
  });

  it('H2 PASSES on installation day, when there is no prior scheduled run at all', async () => {
    stub.runs = [];
    expect(await run()).toBe(0);
  });

  it('H2 reports NOT EVALUATED — loudly — when the caller withheld `actions: read`', async () => {
    stub.runsStatus = 403;
    const lines: string[] = [];
    const code = await expoAdoptable.main({
      env: env(),
      fetch: fetcher(),
      log: (line: string) => lines.push(line),
      now: () => V13_ADOPTABLE_MS,
      sleep: () => Promise.resolve(),
      cwd: workdir,
    });

    // A caller's missing scope, or a GitHub incident, must not become a daily failure
    // email — that is an outage, not a control. But it must not pass silently either:
    // the log names the missing scope and says liveness was not evaluated. H1 (the
    // offline `gco-doctor` rule, a required check) independently guarantees the
    // scheduled caller exists.
    expect(code).toBe(0);
    const output = lines.join('\n');
    expect(output).toContain('not evaluated');
    expect(output).toContain('actions: read');
    expect(stub.issues).toHaveLength(1);
  });

  it('writes its decision to the job summary on every run, including the quiet one', async () => {
    const summaryPath = path.join(workdir, 'summary.md');
    await writeFile(summaryPath, '');
    expect(
      await expoAdoptable.main({
        env: env({ GITHUB_STEP_SUMMARY: summaryPath }),
        fetch: fetcher(),
        log: discard,
        now: () => V13_ADOPTABLE_MS - 1,
        sleep: () => Promise.resolve(),
        cwd: workdir,
      }),
    ).toBe(0);
    const summary = await readFile(summaryPath, 'utf8');
    // The quiet path makes no GitHub write at all, so the summary is the ONLY record
    // that the run happened and what it decided.
    expect(summary).toContain('nothing to do');
    expect(summary).toContain('57.0.12');
  });
});
