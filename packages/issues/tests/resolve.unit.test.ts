// Resolution without a cache (plan step 1.6): one request, folded into the verb's first
// query when it can be, and a miss refuses with the valid set printed.

import { describe, expect, it } from 'vitest';

import { installedVersion, Resolver, selectField, snapshotFrom, type SnapshotField } from '../src/resolve.js';
import { makeNode, PROJECT_FIELDS, PROJECT_ID, RESOLVER_REPLY, run } from './helpers.js';

const FIELDS = PROJECT_FIELDS as SnapshotField[];

function loaded(): Resolver {
  const resolver = new Resolver('galanov-and-co', 6);
  resolver.absorb({ resolver: RESOLVER_REPLY });
  return resolver;
}

describe('selectField', () => {
  it('resolves a single-select value to a field id and an option id', () => {
    expect(selectField({ fields: FIELDS, field: 'Priority', value: 'P1' })).toEqual({
      ok: true,
      fieldId: 'PVTSSF_priority',
      optionId: 'opt_p1',
    });
  });

  it('ignores the same-named org issue field whose projection carries no options', () => {
    const picked = selectField({ fields: FIELDS, field: 'Priority', value: 'P0' });
    expect(picked.ok && picked.fieldId).toBe('PVTSSF_priority');
  });

  it('misses on an unknown option and reports the valid set', () => {
    expect(selectField({ fields: FIELDS, field: 'Priority', value: 'Urgent' })).toEqual({
      ok: false,
      reason: 'no-option',
      valid: ['P0', 'P1', 'P2', 'P3'],
    });
  });

  it('misses on an unknown field and reports the field names', () => {
    const picked = selectField({ fields: FIELDS, field: 'Urgency', value: 'P1' });
    expect(picked.ok).toBe(false);
    expect(!picked.ok && picked.reason).toBe('no-field');
    expect(!picked.ok && picked.valid).toContain('Priority');
  });

  it('resolves a plain field with no value', () => {
    expect(selectField({ fields: FIELDS, field: 'Groomed' })).toEqual({ ok: true, fieldId: 'PVTF_groomed', optionId: null });
  });

  it('refuses an ambiguous plain field rather than guessing', () => {
    const twice = [
      { id: 'a', name: 'Groomed' },
      { id: 'b', name: 'Groomed' },
    ];
    const picked = selectField({ fields: twice, field: 'Groomed' });
    expect(!picked.ok && picked.reason).toBe('ambiguous');
  });

  it('refuses when two single-selects of one name both carry the value', () => {
    const twice = [
      { id: 'a', name: 'Priority', options: [{ id: 'o1', name: 'P0' }] },
      { id: 'b', name: 'Priority', options: [{ id: 'o2', name: 'P0' }] },
    ];
    const picked = selectField({ fields: twice, field: 'Priority', value: 'P0' });
    expect(!picked.ok && picked.reason).toBe('ambiguous');
  });
});

describe('the resolver', () => {
  it('reads project fields, issue fields and issue types out of one reply', () => {
    const snapshot = snapshotFrom({ resolver: RESOLVER_REPLY });
    expect(snapshot?.projectId).toBe('PVT_project6');
    expect(snapshot?.fields.map((field) => field.name)).toContain('Groomed');
    expect(snapshot?.issueFields.map((field) => field.name)).toEqual(['Priority', 'Effort', 'Groomed']);
    expect(snapshot?.issueTypes.map((type) => type.name)).toEqual(['Task', 'Bug', 'Feature']);
  });

  it('takes no snapshot from a reply with no readable project', () => {
    expect(snapshotFrom({ resolver: { projectV2: null } })).toBeNull();
    expect(snapshotFrom(null)).toBeNull();
    const resolver = new Resolver('galanov-and-co', 6);
    resolver.absorb({ resolver: { projectV2: null } });
    expect(resolver.loaded).toBe(false);
    expect(resolver.resolve({ field: 'Status', value: 'Ready' })).toMatchObject({ ok: false });
  });

  it('stops asking for the selection once it holds a snapshot', () => {
    const resolver = new Resolver('galanov-and-co', 6);
    expect(resolver.selection()).toContain('resolver: organization(login: "galanov-and-co")');
    resolver.absorb({ resolver: RESOLVER_REPLY });
    expect(resolver.selection()).toBe('');
  });

  it('gives advice fitted to the miss, not one generic line', () => {
    const resolver = loaded();
    const closedSet = resolver.resolve({ field: 'Effort', value: 'XXL' });
    expect(!closedSet.ok && closedSet.message.join('\n')).toMatch(/closed vocabulary/i);

    const absent = resolver.resolve({ field: 'Urgency', value: 'high' });
    const text = !absent.ok ? absent.message.join('\n') : '';
    expect(text).toMatch(/no `Urgency` field/i);
    expect(text).not.toMatch(/closed vocabulary/i);
  });

  it('prints the valid set on a miss', () => {
    const picked = loaded().resolve({ field: 'Priority', value: 'Urgent' });
    expect(!picked.ok && picked.message.join('\n')).toContain('Valid: P0, P1, P2, P3');
  });

  it('gco-devkit#412: reports a stale client, naming its version, when a field declared as a project field has moved to an organization issue field', () => {
    const resolver = new Resolver('galanov-and-co', 6);
    resolver.absorb({
      resolver: {
        projectV2: { id: PROJECT_ID, fields: { nodes: [{ __typename: 'ProjectV2Field', id: 'PVTF_groomed', name: 'Groomed', dataType: 'DATE' }] } },
        issueFields: {
          nodes: [
            {
              __typename: 'IssueFieldSingleSelect',
              id: 'IFSS_effort_org',
              name: 'Effort',
              dataType: 'SINGLE_SELECT',
              options: [{ id: 'ifo_s', name: 'S' }],
            },
          ],
        },
        issueTypes: { nodes: [] },
      },
    });

    const picked = resolver.resolve({ field: 'Effort', value: 'S' });
    expect(picked.ok).toBe(false);
    const text = !picked.ok ? picked.message.join('\n') : '';
    // The message names the true cause (a location skew) rather than guessing between
    // "not created yet" and "renamed", and names the installed client version so the reader
    // knows what to update.
    expect(text).toMatch(/does not resolve as a project field/i);
    expect(text).toMatch(/exists as an organization issue field/i);
    expect(text).toContain(installedVersion());
    expect(text).not.toMatch(/has not been created yet/i);
    // This direction — the store has the field, this client's schema hasn't caught up — is a
    // client that is OLDER than the store. The fix is a package update.
    expect(text).toMatch(/is older than the store/i);
    expect(text).toMatch(/update the installed package/i);
  });

  it('gco-devkit#412: the same skew detection runs the other direction, project field found where an issue field was declared', () => {
    const resolver = new Resolver('galanov-and-co', 6);
    resolver.absorb({
      resolver: {
        projectV2: {
          id: PROJECT_ID,
          fields: {
            nodes: [
              {
                __typename: 'ProjectV2SingleSelectField',
                id: 'PVTSSF_effort',
                name: 'Effort',
                dataType: 'SINGLE_SELECT',
                options: [{ id: 'opt_s', name: 'S' }],
              },
            ],
          },
        },
        issueFields: { nodes: [] },
        issueTypes: { nodes: [] },
      },
    });

    const picked = resolver.resolveIssueField({ field: 'Effort', value: 'S' });
    expect(picked.ok).toBe(false);
    const text = !picked.ok ? picked.message.join('\n') : '';
    expect(text).toMatch(/does not resolve as an organization issue field/i);
    expect(text).toContain(installedVersion());
    expect(text).not.toMatch(/was renamed/i);
    // This direction — the client's schema expects a migration the store hasn't received yet —
    // is a client that is NEWER than the store. Naming "update the package" here would be
    // backwards, so the remedy is `schema apply`, not a package bump.
    expect(text).toMatch(/is newer than the store/i);
    expect(text).toMatch(/issues schema apply --apply/i);
    expect(text).not.toMatch(/update the installed package/i);
  });

  it('gco-devkit#412: a field genuinely absent from both surfaces still gets the original either/or advice, without claiming those are ruled out', () => {
    const resolver = loaded();
    const missing = resolver.resolve({ field: 'Urgency', value: 'high' });
    const text = !missing.ok ? missing.message.join('\n') : '';
    expect(text).toMatch(/has not been created yet/i);
    expect(text).toMatch(/not a stale-client location skew/i);
    expect(text).not.toContain(installedVersion());
  });

  it('gco-devkit#412: the issue-field side of the genuine-absence case gives its own advice, not a skew claim', () => {
    const resolver = loaded();
    const missing = resolver.resolveIssueField({ field: 'Urgency', value: 'high' });
    const text = !missing.ok ? missing.message.join('\n') : '';
    expect(text).toMatch(/carries no `Urgency` issue field/i);
    expect(text).toMatch(/not a stale-client location skew/i);
    expect(text).not.toContain(installedVersion());
  });

  it('resolves an issue type by name, and refuses one the organisation lacks with the valid set', () => {
    const resolver = loaded();
    expect(resolver.issueType('Bug')).toEqual({ ok: true, issueTypeId: 'IT_bug' });
    const miss = resolver.issueType('Chore');
    expect(!miss.ok && miss.message.join('\n')).toContain('Valid: Task, Bug, Feature');
  });

  it('rides the verb’s own first query, so resolution costs no request of its own', async () => {
    const { code, calls } = await run(['start', '--issue', 'gco-portfolio#3'], {
      nodes: [makeNode({ fields: { Status: 'Ready', Groomed: '2026-08-01' } })],
    });
    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.query).toContain('resolver: organization(');
    expect(calls.filter((call) => call.query.includes('resolver: organization('))).toHaveLength(1);
  });

  it('issues the resolution on its own only when no earlier request carried it', async () => {
    // `ready --all` makes no per-issue read to fold it into, so its first request IS the
    // resolution — and it is still made exactly once.
    const { calls } = await run(['ready', '--all'], {
      nodes: [makeNode({ fields: { Groomed: '2026-08-01' } })],
    });
    expect(calls[0]?.query).toMatch(/^query \{ resolver: organization\(/);
    expect(calls.filter((call) => call.query.includes('resolver: organization('))).toHaveLength(1);
  });
});
