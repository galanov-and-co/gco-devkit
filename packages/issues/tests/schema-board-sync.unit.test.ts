// `issues schema verify`'s two board-sync checks (galanov-and-co/gco-portfolio#151): the
// project's built-in workflows against the `workflows:` block, and every item whose Status
// contradicts its issue's state. Lines and exit codes are asserted whole.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED } from '../src/gh.js';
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
  it('matches the live workflow set the shipped schema declares, and reads it in the project request', async () => {
    const { code, lines, calls } = await runSchema(['schema', 'verify'], cleanStore());
    expect(code).toBe(EXIT_OK);
    expect(lines).toContain('  match — the store is what the schema declares.');
    expect(lines).toContain(CLEAN_STATUS);
    const project = calls.filter((call) => call.query.includes('fields(first: 50)'));
    expect(project).toHaveLength(1);
    expect(project[0]?.query).toContain('workflows(first: 50) { totalCount nodes { name enabled } }');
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
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress' }));
    store.events['gco-portfolio#152'] = [
      { createdAt: '2026-09-23T15:23:15Z', actor: 'github-project-automation', project: 6 },
      { createdAt: '2026-09-23T16:00:00Z', actor: 'someone-else', project: 7 },
      { createdAt: '2026-09-23T15:40:00Z', actor: 'agalanov-n', project: 6 },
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
    store.events['gco-portfolio#153'] = [{ createdAt: '2026-09-23T15:00:00Z', actor: 'agalanov-n', project: 6 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-portfolio#153: CLOSED at none, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by agalanov-n at 2026-09-23T15:00:00Z) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('still prints the line when the timeline has not recorded the Status write yet', async () => {
    // Timeline project events arrive 20 min or more after the write (plan amendment
    // 2026-09-23): the item already reads the new Status, its timeline has no event for it.
    const store = cleanStore();
    store.items.push(issue({ number: 152, state: 'CLOSED', closedAt: CLOSED_AT, status: 'In Progress' }));
    store.events['gco-portfolio#152'] = [{ createdAt: '2026-09-23T16:00:00Z', actor: 'someone-else', project: 7 }];
    const { code, lines } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(lines).toContain(
      '    gco-portfolio#152: CLOSED at In Progress, expected Done (closed 2026-09-23T15:23:13Z; ' +
        'Status last written by: actor not yet recorded) — remedy: reopen, then re-close with the same reason',
    );
  });

  it('reports an open item at Done with the remedy of setting Ready by hand', async () => {
    const store = cleanStore();
    store.items.push(issue({ number: 7, repo: 'gco-devkit', status: 'Done' }));
    store.events['gco-devkit#7'] = [{ createdAt: '2026-09-20T09:00:00Z', actor: 'agalanov-n', project: 6 }];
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
    store.events['gco-portfolio#359'] = [{ createdAt: '2026-09-23T15:40:00Z', actor: 'agalanov-n', project: 6 }];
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
