// `issues schema verify`'s two board-sync checks (galanov-and-co/gco-portfolio#151): the
// project's built-in workflows against the `workflows:` block, and every item whose Status
// contradicts its issue's state. Lines and exit codes are asserted whole.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, type GhResult } from '../src/gh.js';
import { loadSchema, SchemaError } from '../src/schema/load.js';
import { mutations } from './helpers.js';
import { cleanStore, runSchema, type Store, type StoreItem } from './schema-double.js';
import { mutatedSchema, rawStatus, schemaText } from './schema-fixtures.js';

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), 'gco-issues-board-sync-'));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function schemaFile(text: string): string {
  const file = path.join(sandbox, 'issue-schema.yaml');
  writeFileSync(file, text);
  return file;
}

function workflow(store: Store, name: string): { name: string; enabled: boolean } {
  const found = store.workflows.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`fixture: no live workflow ${name}`);
  return found;
}

const CLEAN_STATUS = '  status: 2 issue item(s) checked, 0 drifted; 0 open with no status (not drift); 0 pull request or draft item(s) skipped.';

describe('the workflows block', () => {
  it('loads as the seven API-visible workflows, in declared order', () => {
    expect(loadSchema().workflows).toEqual([
      { name: 'Item closed', enabled: true },
      { name: 'Item reopened', enabled: true },
      { name: 'Pull request merged', enabled: true },
      { name: 'Auto-close issue', enabled: true },
      { name: 'Pull request linked to issue', enabled: false },
      { name: 'Item added to project', enabled: false },
      { name: 'Auto-add sub-issues to project', enabled: false },
    ]);
  });

  it('refuses a workflow state that is not a boolean', () => {
    const load = (): unknown =>
      mutatedSchema((raw) => {
        (raw['workflows'] as Record<string, unknown>)['Item closed'] = 'on';
      });
    expect(load).toThrow(SchemaError);
    expect(load).toThrow('/workflows/Item closed must be boolean');
  });

  it('refuses a Status set with no terminal option, which add, link and verify read', () => {
    const load = (): unknown =>
      mutatedSchema((raw) => {
        const done = rawStatus(raw).options.find((option) => option['key'] === 'done')!;
        done['roles'] = ['post-promotion'];
      });
    expect(load).toThrow('/fields Status: the role `terminal` must pick exactly one option, and picks 0');
  });
});

describe('schema verify: the built-in workflows', () => {
  it('matches the live workflow set the shipped schema declares, reading it in a request apart from the fields', async () => {
    const { code, lines, calls } = await runSchema(['schema', 'verify'], cleanStore());
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('  match — the store is what the schema declares.');
    expect(lines).toContain(CLEAN_STATUS);
    // galanov-and-co/gco-devkit#577: one request carrying both let a refused `workflows` null
    // the whole project node, fields included.
    const fields = calls.filter((call) => call.query.includes('projectV2(number: 6) { id fields(first: 50)'));
    const workflows = calls.filter((call) => call.query.includes('workflows(first: 50) { totalCount nodes { name enabled } }'));
    expect(fields).toHaveLength(1);
    expect(workflows).toHaveLength(1);
    expect(fields[0]?.query).not.toContain('workflows(');
    expect(workflows[0]?.query).not.toContain('fields(');
  });

  it('fails on `Pull request linked to issue` switched back on, naming it', async () => {
    const store = cleanStore();
    workflow(store, 'Pull request linked to issue').enabled = true;
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain('  drift — 1 finding(s):');
    expect(lines).toContain(
      '    workflow_enabled_mismatch: project workflow `Pull request linked to issue` — schema: enabled: false · live: enabled: true',
    );
    expect(mutations(calls)).toEqual([]);
  });

  it('gives a declared workflow the API no longer lists its own line', async () => {
    const store = cleanStore();
    store.workflows = store.workflows.filter((entry) => entry.name !== 'Item reopened');
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain('    workflow_missing: project workflow `Item reopened` — schema: declared (enabled: true) · live: absent');
  });

  it('gives an undeclared live workflow its own line', async () => {
    const store = cleanStore();
    store.workflows.push({ name: 'Auto-archive items', enabled: true });
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    workflow_undeclared: project workflow `Auto-archive items` (enabled: true) — schema: not declared · live: present',
    );
  });

  it('reports a workflow the API lists twice, in verify and in apply, and writes nothing', async () => {
    const store = cleanStore();
    store.workflows.push({ name: 'Item closed', enabled: true });
    const verified = await runSchema(['schema', 'verify'], store);
    expect(verified.code).toBe(EXIT_REFUSED);
    expect(verified.lines).toContain('  drift — 1 finding(s):');
    expect(verified.lines).toContain('    workflow_duplicate: project workflow `Item closed` — schema: declared once · live: listed 2 times');
    const applied = await runSchema(['schema', 'apply', '--apply'], store);
    expect(applied.code).toBe(EXIT_REFUSED);
    expect(applied.lines).toContain(
      "    project workflow `Item closed` is listed 2 times; apply never changes a workflow — remove the duplicate on the project's Workflows page",
    );
    expect(mutations(applied.calls)).toEqual([]);
  });

  it.each([
    ['listed 7 of 51', 51, 'issues schema: project workflows listed 7 of 51. A partial listing cannot show an object is absent,'],
    ['no totalCount', null, 'issues schema: project workflows came back without a totalCount, so it cannot be shown to be complete.'],
  ])('exits 2 on a workflow listing with %s, comparing nothing', async (_what, total, line) => {
    const store = cleanStore();
    store.totals = { workflows: total };
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toContain(line);
  });

  // galanov-and-co/gco-devkit#577 — the daily run's token, Projects: read, is refused the
  // workflows (run 36104789964). A refusal is exit 2 in every mode, never a match: a read that
  // did not happen cannot show the workflows agree (galanov-and-co/gco-devkit#392).
  const REFUSED = 'You do not have permission to access workflows';
  const REFUSAL_LINES = [
    'issues schema: could not read the built-in workflows of project galanov-and-co/6, so nothing was compared.',
    '  An App installation token needs Projects: write to read them; GitHub refuses them under Projects: read.',
    `  GitHub: ${REFUSED}`,
    '  `gh` exited 1.',
  ];
  const withoutWorkflows = (): string =>
    schemaText((raw) => {
      delete raw['workflows'];
    });

  it.each([
    ['verify, strict', (): string[] => ['schema', 'verify']],
    ['verify, strict, no workflows block', (): string[] => ['schema', 'verify', '--schema', schemaFile(withoutWorkflows())]],
    ['verify --pending', (): string[] => ['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main']],
    ['apply, dry run', (): string[] => ['schema', 'apply']],
    ['apply --apply', (): string[] => ['schema', 'apply', '--apply']],
  ])('exits 2 on a refused workflows read (%s), naming the workflows, the permission and GitHub\'s cause', async (_what, argv) => {
    const store = cleanStore();
    store.refuseWorkflows = REFUSED;
    const { code, lines, calls } = await runSchema(argv(), store, { base: schemaText() });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toEqual(REFUSAL_LINES);
    // The fields were read on their own request, and came back.
    expect(calls.filter((call) => call.query.includes('fields(first: 50)'))).toHaveLength(1);
    expect(mutations(calls)).toEqual([]);
  });

  it('names Projects: write when GitHub refuses the workflows as FORBIDDEN, and writes nothing', async () => {
    const store = cleanStore();
    store.refuseWorkflows = REFUSED;
    const { code, lines, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toContain(REFUSAL_LINES[1]);
    expect(mutations(calls)).toEqual([]);
  });

  // Review 1 S1: the permission line is a claim, printed only when GitHub's refusal
  // established it. A transport failure, a rate limit or an empty reply under a token that may
  // already hold Projects: write must not read as a permission problem.
  it.each([
    [
      'gh returns no data (transport failure)',
      (): Partial<GhResult> => ({ code: 1, stdout: '', stderr: 'gh: HTTP 502: Bad Gateway' }),
      ['  `gh` exited 1.', '    gh: HTTP 502: Bad Gateway'],
    ],
    [
      'GitHub refuses them as RATE_LIMITED',
      (): Partial<GhResult> => ({
        code: 1,
        stdout: JSON.stringify({
          data: { organization: { projectV2: null } },
          errors: [{ type: 'RATE_LIMITED', path: ['organization', 'projectV2', 'workflows'], message: 'API rate limit exceeded' }],
        }),
        stderr: 'gh: API rate limit exceeded',
      }),
      ['  GitHub: API rate limit exceeded', '  `gh` exited 1.'],
    ],
    [
      'they come back null with no error',
      (): Partial<GhResult> => ({ code: 0, stdout: JSON.stringify({ data: { organization: { projectV2: null } } }) }),
      ['  GitHub returned no workflows and gave no cause.'],
    ],
  ])('exits 2 when %s, naming the workflows and the cause but no permission, and writes nothing', async (_what, answer, cause) => {
    for (const argv of [['schema', 'verify'], ['schema', 'apply', '--apply']]) {
      const store = cleanStore();
      store.fail = (call) => (call.query.includes('workflows(first:') ? answer() : undefined);
      const { code, lines, calls } = await runSchema(argv, store);
      expect(code).toBe(EXIT_CANNOT_RUN);
      expect(lines).toEqual([REFUSAL_LINES[0], ...cause]);
      expect(lines.some((line) => line.includes('Projects: write'))).toBe(false);
      expect(mutations(calls)).toEqual([]);
    }
  });

  it('reads an empty workflow listing as every declared workflow missing, not as a match', async () => {
    const store = cleanStore();
    store.workflows = [];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain('  drift — 7 finding(s):');
    expect(lines).toContain('    workflow_missing: project workflow `Item closed` — schema: declared (enabled: true) · live: absent');
  });

  it('matches an empty workflow listing against a schema that declares no workflows block', async () => {
    const store = cleanStore();
    store.workflows = [];
    const { code, lines } = await runSchema(['schema', 'verify', '--schema', schemaFile(withoutWorkflows())], store);
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('  match — the store is what the schema declares.');
  });

  it('still reads the workflows when the schema declares no workflows block: every live one is undeclared', async () => {
    const { code, lines } = await runSchema(['schema', 'verify', '--schema', schemaFile(withoutWorkflows())], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain('  drift — 7 finding(s):');
    expect(lines).toContain(
      '    workflow_undeclared: project workflow `Pull request merged` (enabled: true) — schema: not declared · live: present',
    );
  });

  it('schema apply reports a workflow difference and never writes one', async () => {
    const store = cleanStore();
    workflow(store, 'Pull request linked to issue').enabled = true;
    const { code, lines, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    project workflow `Pull request linked to issue` is on, declared off; apply never changes a workflow — set it on the project\'s Workflows page',
    );
    expect(mutations(calls)).toEqual([]);
  });
});

describe('schema verify --pending: the built-in workflows', () => {
  it('loads a base with no workflows block, and tolerates nothing for a store that already matches', async () => {
    const base = schemaText((raw) => {
      delete raw['workflows'];
    });
    const { code, lines } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], cleanStore(), {
      base,
    });
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('  match — the store is what the schema declares.');
  });

  it('tolerates a workflow the branch newly declares that the API does not list yet', async () => {
    const branch = schemaText((raw) => {
      (raw['workflows'] as Record<string, boolean>)['Auto-archive items'] = false;
    });
    const { code, lines } = await runSchema(['schema', 'verify', '--schema', schemaFile(branch), '--pending', 'origin/main'], cleanStore(), {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain(
      '  pending (this branch adds or moves it): workflow_missing: project workflow `Auto-archive items` — schema: declared (enabled: false) · live: absent',
    );
  });

  it('still exits 1 on a workflow difference the branch did not add', async () => {
    const store = cleanStore();
    workflow(store, 'Pull request linked to issue').enabled = true;
    const { code, lines } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], store, {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    workflow_enabled_mismatch: project workflow `Pull request linked to issue` — schema: enabled: false · live: enabled: true',
    );
  });
});

/** An issue item. */
function issue(overrides: Partial<StoreItem> & { number: number }): StoreItem {
  return { id: `PVTI_${overrides.number}`, type: 'ISSUE', repo: 'gco-portfolio', state: 'OPEN', closedAt: null, status: 'Ready', ...overrides };
}

const CLOSED_AT = '2026-09-23T15:23:13Z';

describe('schema verify: status drift', () => {
  it('reports a closed item left at In Progress with its last Status writer and the remedy, and fails', async () => {
    const store = cleanStore();
    // The newest project-6 event wrote the current Status at the value's `updatedAt` — the
    // boundary of "at or after" — so it names the writer.
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress', statusUpdatedAt: '2026-09-23T15:40:00Z' }));
    store.events['gco-portfolio#152'] = [
      { createdAt: '2026-09-23T15:23:15Z', status: 'Done', actor: 'github-project-automation', project: 6 },
      { createdAt: '2026-09-23T16:00:00Z', status: 'Done', actor: 'someone-else', project: 7 },
      { createdAt: '2026-09-23T15:40:00Z', status: 'In Progress', actor: 'agalanov-n', project: 6 },
    ];
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain('  status: 3 issue item(s) checked, 1 drifted; 0 open with no status (not drift); 0 pull request or draft item(s) skipped.');
    expect(lines).toContain(
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by agalanov-n at 2026-09-23T15:40:00Z) — remedy: reopen, then re-close with the same reason',
    );
    expect(mutations(calls)).toEqual([]);
  });

  it('reports a closed item with no Status at all', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 153, state: 'CLOSED', closedAt: CLOSED_AT, status: null }));
    // No Status means no field value and so no `updatedAt`: the event is matched on its status alone.
    store.events['gco-portfolio#153'] = [{ createdAt: '2026-09-23T15:00:00Z', status: '', actor: 'agalanov-n', project: 6 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-portfolio#153: CLOSED at none, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by agalanov-n at 2026-09-23T15:00:00Z) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('still prints the line when the timeline has not recorded the Status write yet', async () => {
    // Timeline project events arrive after a lag of at least ~2 h (measured 2026-09-23 16:54Z; no upper
    // bound measured; plan amendment 2026-09-23, implementation review 2, S-C): the item already reads
    // the new Status, and its timeline has no event for it.
    const store = cleanStore();
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress', statusUpdatedAt: '2026-09-23T15:45:00Z' }));
    store.events['gco-portfolio#152'] = [{ createdAt: '2026-09-23T16:00:00Z', status: 'In Progress', actor: 'someone-else', project: 7 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded (Status set 2026-09-23T15:45:00Z)) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('names no writer when only an earlier write has reached the timeline (Y as read live at 15:51Z)', async () => {
    // Review M1: the capture's Inbox seed is recorded, the writes after it are not. The newest
    // recorded event wrote a different Status, so it cannot be the write that caused the drift.
    const store = cleanStore();
    store.items.push(
      issue({ number: 152, state: 'CLOSED', closedAt: '2026-09-23T15:30:28Z', status: 'In Progress', statusUpdatedAt: '2026-09-23T17:00:00Z' }),
    );
    store.events['gco-portfolio#152'] = [{ createdAt: '2026-09-23T15:23:03Z', status: 'Inbox', actor: 'agalanov-n', project: 6 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines.filter((line) => line.includes('#152'))).toEqual([
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:30:28Z; ' +
        'Status last written by: actor not yet recorded (Status set 2026-09-23T17:00:00Z)) — remedy: reopen, then re-close with the same reason',
    ]);
  });

  it('names no writer when the newest event wrote the same Status before the value last changed', async () => {
    // A same-Status rewrite whose event has not arrived (measured live 2026-09-23: gco-portfolio#46).
    const store = cleanStore();
    store.items.push(issue({ number: 7, repo: 'gco-devkit', status: 'Done', statusUpdatedAt: '2026-09-23T14:44:08Z' }));
    store.events['gco-devkit#7'] = [{ createdAt: '2026-09-23T14:44:07Z', status: 'Done', actor: 'github-project-automation', project: 6 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines.filter((line) => line.includes('#7:'))).toEqual([
      '    gco-devkit#7: OPEN at Done (Status last written by: actor not yet recorded (Status set 2026-09-23T14:44:08Z)) — remedy: set Ready by hand',
    ]);
  });

  it('names no writer for a cleared Status whose clearing event has not arrived', async () => {
    // No value means no `updatedAt`, so the status comparison is the only guard: the newest
    // recorded event wrote Done, and the write that cleared it is still in the lag.
    const store = cleanStore();
    store.items.push(issue({ number: 154, state: 'CLOSED', closedAt: CLOSED_AT, status: null }));
    store.events['gco-portfolio#154'] = [{ createdAt: '2026-09-23T15:23:15Z', status: 'Done', actor: 'github-project-automation', project: 6 }];
    const { lines } = await runSchema(['schema', 'verify'], store);
    expect(lines.filter((line) => line.includes('#154'))).toEqual([
      '    gco-portfolio#154: CLOSED at none, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded) — remedy: reopen, then re-close with the same reason',
    ]);
  });

  it('names no writer for an event newer than the item read that wrote a different Status', async () => {
    // A write landing between the item read and the history read: its event is recorded, and
    // it is not the write the item read saw.
    const store = cleanStore();
    store.items.push(issue({ number: 155, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress', statusUpdatedAt: '2026-09-23T16:00:00Z' }));
    store.events['gco-portfolio#155'] = [{ createdAt: '2026-09-23T16:05:00Z', status: 'Done', actor: 'github-project-automation', project: 6 }];
    const { lines } = await runSchema(['schema', 'verify'], store);
    expect(lines.filter((line) => line.includes('#155'))).toEqual([
      '    gco-portfolio#155: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded (Status set 2026-09-23T16:00:00Z)) — remedy: reopen, then re-close with the same reason',
    ]);
  });

  it('picks the newest project event by time, not by its place in the reply', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress', statusUpdatedAt: '2026-09-23T16:10:00Z' }));
    store.events['gco-portfolio#152'] = [
      { createdAt: '2026-09-23T16:10:00Z', status: 'In Progress', actor: 'agalanov-n', project: 6 },
      { createdAt: '2026-09-23T15:23:15Z', status: 'Done', actor: 'github-project-automation', project: 6 },
    ];
    const { lines } = await runSchema(['schema', 'verify'], store);
    expect(lines.filter((line) => line.includes('#152'))).toEqual([
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by agalanov-n at 2026-09-23T16:10:00Z) — remedy: reopen, then re-close with the same reason',
    ]);
  });

  it('keeps the owner of an issue from outside the organization, in the line and in its history read', async () => {
    const store = cleanStore();
    store.items.push({
      id: 'PVTI_other', type: 'ISSUE', owner: 'other-org', repo: 'tool', number: 5, state: 'CLOSED', closedAt: CLOSED_AT, status: 'Ready',
      statusUpdatedAt: '2026-09-23T10:00:00Z',
    });
    store.events['other-org/tool#5'] = [{ createdAt: '2026-09-23T10:00:00Z', status: 'Ready', actor: 'someone', project: 6 }];
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines.filter((line) => line.includes('#5:'))).toEqual([
      '    other-org/tool#5: CLOSED at Ready, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by someone at 2026-09-23T10:00:00Z) — remedy: reopen, then re-close with the same reason',
    ]);
    expect(calls.find((call) => call.query.includes('timelineItems('))?.query).toContain(
      'i0: repository(owner: "other-org", name: "tool") { issue(number: 5) {',
    );
  });

  it('reports an open item at Done with the remedy of setting Ready by hand', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 7, repo: 'gco-devkit', status: 'Done', statusUpdatedAt: '2026-09-20T09:00:00Z' }));
    store.events['gco-devkit#7'] = [{ createdAt: '2026-09-20T09:00:00Z', status: 'Done', actor: 'agalanov-n', project: 6 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-devkit#7: OPEN at Done (Status last written by agalanov-n at 2026-09-20T09:00:00Z) — remedy: set Ready by hand',
    );
  });

  it('prints nothing for an open item with no status, an open item mid-lifecycle, an archived Done item, or a pull request, and passes', async () => {
    const store = cleanStore();
    store.items.push(
      issue({ number: 10, status: null }),
      issue({ number: 11, status: 'In Progress' }),
      issue({ number: 12, status: 'Watch' }),
      issue({ number: 13, state: 'CLOSED', closedAt: CLOSED_AT, status: 'Done', isArchived: true }),
      { id: 'PVTI_pr', type: 'PULL_REQUEST', status: 'In Progress' },
      { id: 'PVTI_draft', type: 'DRAFT_ISSUE', status: null },
    );
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('  status: 6 issue item(s) checked, 0 drifted; 1 open with no status (not drift); 2 pull request or draft item(s) skipped.');
    expect(lines.filter((line) => line.startsWith('    '))).toEqual([]);
    expect(calls.filter((call) => call.query.includes('timelineItems('))).toEqual([]);
  });

  it('checks an archived closed item exactly like an unarchived one', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 14, state: 'CLOSED', closedAt: CLOSED_AT, status: 'Ready', isArchived: true }));
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-portfolio#14: CLOSED at Ready, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('reads the last writer of 60 drifted items in two aliased requests of up to 50', async () => {
    const store = cleanStore();
    for (let number = 300; number < 360; number += 1) {
      store.items.push(issue({ number, state: 'CLOSED', closedAt: CLOSED_AT, status: 'Ready' }));
    }
    store.events['gco-portfolio#359'] = [{ createdAt: '2026-09-23T15:40:00Z', status: 'Ready', actor: 'agalanov-n', project: 6 }];
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    const histories = calls.filter((call) => call.query.includes('timelineItems('));
    expect(histories).toHaveLength(2);
    expect(histories[0]?.query).toContain('i0: repository(owner: "galanov-and-co", name: "gco-portfolio") { issue(number: 300) {');
    expect(histories[0]?.query).toContain('i49: repository(owner: "galanov-and-co", name: "gco-portfolio") { issue(number: 349) {');
    expect(histories[0]?.query).not.toContain('i50:');
    expect(histories[1]?.query).toContain('i9: repository(owner: "galanov-and-co", name: "gco-portfolio") { issue(number: 359) {');
    expect(histories[1]?.query).not.toContain('i10:');
    expect(lines.filter((line) => line.startsWith('    gco-portfolio#'))).toHaveLength(60);
    expect(lines).toContain(
      '    gco-portfolio#300: CLOSED at Ready, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded) — remedy: reopen, then re-close with the same reason',
    );
    expect(lines).toContain(
      '    gco-portfolio#359: CLOSED at Ready, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by agalanov-n at 2026-09-23T15:40:00Z) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('exits 2 when a drifted item\'s Status history cannot be read, printing no drift line', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress' }));
    store.events['gco-portfolio#152'] = null;
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toContain('issues schema: could not read the Status history of gco-portfolio#152.');
    expect(lines.some((entry) => entry.includes('#152: CLOSED'))).toBe(false);
  });

  it('pages every item, asking for archived and unarchived items alike', async () => {
    const store = cleanStore();
    for (let number = 100; number < 250; number += 1) store.items.push(issue({ number }));
    store.items.push(issue({ number: 999, state: 'CLOSED', closedAt: CLOSED_AT, status: 'Blocked' }));
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    const pages = calls.filter((call) => call.query.includes('items(first: 100'));
    expect(pages).toHaveLength(2);
    expect(pages[0]?.query).toContain('items(first: 100, archivedStates: [ARCHIVED, NOT_ARCHIVED]) {');
    expect(pages[1]?.query).toContain('items(first: 100, archivedStates: [ARCHIVED, NOT_ARCHIVED], after: "100") {');
    expect(lines).toContain('  status: 153 issue item(s) checked, 1 drifted; 0 open with no status (not drift); 0 pull request or draft item(s) skipped.');
  });

  it('exits 2 when the item scan does not finish within the page limit, reporting no status verdict', async () => {
    const store = cleanStore();
    store.endlessItems = true;
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toContain('issues schema: the project item scan did not finish within 50 pages.');
    expect(calls.filter((call) => call.query.includes('items(first: 100'))).toHaveLength(50);
    expect(lines.some((entry) => entry.startsWith('  status:'))).toBe(false);
  });

  it.each([
    ['a listing shorter than its totalCount', (store: Store) => (store.totals = { items: 3 }), 'issues schema: project items listed 2 of 3. A partial listing cannot show an object is absent,'],
    ['a listing with no totalCount', (store: Store) => (store.totals = { items: null }), 'issues schema: project items came back without a totalCount, so it cannot be shown to be complete.'],
    [
      'an issue item this token cannot read',
      (store: Store) => store.items.push({ id: 'PVTI_hidden', type: 'ISSUE', unreadable: true }),
      'issues schema: project item PVTI_hidden (ISSUE) came back with no readable content, so its Status cannot be checked.',
    ],
    [
      'a redacted item',
      (store: Store) => store.items.push({ id: 'PVTI_redacted', type: 'REDACTED' }),
      'issues schema: project item PVTI_redacted (REDACTED) came back with no readable content, so its Status cannot be checked.',
    ],
  ])('exits 2 on %s, reporting no status verdict', async (_what, breakStore, line) => {
    const store = cleanStore();
    breakStore(store);
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toContain(line);
    expect(lines.some((entry) => entry.startsWith('  status:'))).toBe(false);
  });

  it('under --pending prints the status drift and exits 0 for it', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress' }));
    const { code, lines, calls } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], store, {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain(
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded) — remedy: reopen, then re-close with the same reason',
    );
    expect(lines).toContain('  status drift is reported, not failed, under --pending: a pull request can neither cause nor fix it.');
    expect(mutations(calls)).toEqual([]);
  });
});
