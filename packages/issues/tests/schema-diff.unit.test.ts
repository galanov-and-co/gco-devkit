// `diffSchema(spec, live)`: one fixture per finding class, a clean store returning none, and
// pending mode (D17).

import { describe, expect, it } from 'vitest';

import { diffPending, diffSchema, partitionPending, pendingAdditions, type LiveStore } from '../src/schema/diff.js';
import { loadSchema } from '../src/schema/load.js';
import { mutatedSchema, rawStatus } from './schema-fixtures.js';

const spec = loadSchema();

/** One declared field as the live store reports it, on whichever surface it lives. */
function liveField(field: (typeof spec.fields)[number]) {
  return {
    name: field.name,
    dataType: field.type.toUpperCase(),
    ...(field.options === undefined
      ? {}
      : {
          // Descriptions are read live only for organization issue fields (galanov-and-co/gco-devkit#463); a
          // project field's option never carries one here, matching `resolveField`'s surfaces.
          options: field.options.map((option) => ({
            name: option.name,
            ...(field.location === 'issue_field' && option.description !== undefined ? { description: option.description } : {}),
          })),
        }),
  };
}

/** A live store matching the shipped schema on every surface. */
function cleanLive(): Required<LiveStore> {
  return {
    projectFields: [
      { name: 'Title', dataType: 'TITLE' },
      { name: 'Labels', dataType: 'LABELS' },
      ...spec.fields.filter((field) => field.location === 'project_field').map(liveField),
    ],
    issueFields: spec.fields.filter((field) => field.location === 'issue_field').map(liveField),
    issueTypes: spec.issueTypes.map((type) => ({ name: type.name })),
    repositories: ['gco-wiki', 'sofuji'].map((name) => ({ name, labels: spec.labels.map((label) => label.name) })),
    botLabels: [{ repository: 'gco-wiki', source: '.github/release-please-config.json', label: 'bot' }],
    // Derived from the schema, as every surface here is: this file tests the diff, and
    // tests/schema-board-sync.unit.test.ts tests the shipped declaration against a literal.
    workflows: spec.workflows.map((workflow) => ({ ...workflow })),
  };
}

describe('diffSchema', () => {
  it('returns no finding for a store that matches', () => {
    expect(diffSchema(spec, cleanLive())).toEqual([]);
  });

  it('unresolved — a declared field, issue type or project field that resolves to nothing', () => {
    const live = cleanLive();
    live.projectFields = live.projectFields.filter((field) => field.name !== 'Status');
    live.issueFields = live.issueFields.filter((field) => field.name !== 'Groomed');
    live.issueTypes = live.issueTypes.filter((type) => type.name !== 'Bug');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'unresolved', surface: 'project_field', key: 'status', name: 'Status' },
      { kind: 'unresolved', surface: 'issue_field', key: 'groomed', name: 'Groomed' },
      { kind: 'unresolved', surface: 'issue_type', key: 'bug', name: 'Bug' },
    ]);
  });

  it('option_missing — an exact field lacking a declared option', () => {
    const live = cleanLive();
    const status = live.projectFields.find((field) => field.name === 'Status');
    status!.options = status!.options!.filter((option) => option.name !== 'Watch');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'option_missing', field: 'status', fieldName: 'Status', option: 'watch', optionName: 'Watch' },
    ]);
  });

  it('option_description_mismatch — a declared organization issue-field option whose live description is null', () => {
    const live = cleanLive();
    const priority = live.issueFields.find((field) => field.name === 'Priority')!;
    const p0 = priority.options!.find((option) => option.name === 'P0')!;
    const expected = p0.description!;
    delete (p0 as { description?: string }).description;
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'option_description_mismatch', field: 'priority', fieldName: 'Priority', option: 'p0', optionName: 'P0', expected, actual: null },
    ]);
  });

  it('option_description_mismatch — a declared organization issue-field option whose live description differs', () => {
    const live = cleanLive();
    const priority = live.issueFields.find((field) => field.name === 'Priority')!;
    const p0 = priority.options!.find((option) => option.name === 'P0')!;
    const expected = p0.description!;
    p0.description = 'a different description entirely';
    expect(diffSchema(spec, live)).toEqual([
      {
        kind: 'option_description_mismatch',
        field: 'priority',
        fieldName: 'Priority',
        option: 'p0',
        optionName: 'P0',
        expected,
        actual: 'a different description entirely',
      },
    ]);
  });

  it('matching organization issue-field option descriptions raise no finding', () => {
    // cleanLive() already carries every declared description verbatim (galanov-and-co/gco-devkit#463).
    expect(diffSchema(spec, cleanLive())).toEqual([]);
  });

  it('an undeclared option description is never compared, even when live carries one', () => {
    const undeclared = mutatedSchema((raw) => {
      const priority = raw.fields.find((field) => field['key'] === 'priority')!;
      const p0 = (priority.options as Array<Record<string, unknown>>).find((option) => option['key'] === 'p0')!;
      delete p0['description'];
    });
    const live: Required<LiveStore> = {
      ...cleanLive(),
      issueFields: undeclared.fields
        .filter((field) => field.location === 'issue_field')
        .map((field) => ({
          name: field.name,
          dataType: field.type.toUpperCase(),
          ...(field.options === undefined
            ? {}
            : {
                options: field.options.map((option) => ({
                  name: option.name,
                  description:
                    option.key === 'p0' ? 'a live description the schema never declared' : (option.description as string),
                })),
              }),
        })),
    };
    expect(diffSchema(undeclared, live)).toEqual([]);
  });

  it('option_extra — an exact field carrying an undeclared option', () => {
    const live = cleanLive();
    live.issueFields.find((field) => field.name === 'Effort')!.options!.push({ name: 'XL' });
    expect(diffSchema(spec, live)).toEqual([{ kind: 'option_extra', field: 'effort', fieldName: 'Effort', optionName: 'XL' }]);
  });

  it('label_missing — a declared label absent from one scoped repository, named per repository', () => {
    const live = cleanLive();
    live.repositories[1]!.labels = live.repositories[1]!.labels.filter((label) => label !== 'autorelease: tagged');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'label_missing', label: 'autorelease-tagged', labelName: 'autorelease: tagged', repository: 'sofuji' },
    ]);
  });

  it('label_missing names a repository missing `needs-human`, the label this phase introduced', () => {
    // The case above removes `autorelease: tagged`, which predates the label consolidation, so
    // the labels that consolidation ADDED were never themselves a fixture. The mechanism iterates
    // the schema's declared labels and is label-agnostic — which is the point worth pinning: this
    // case must pass for the same reason that one does, and if it ever diverges the iteration has
    // grown a special case.
    const live = cleanLive();
    live.repositories[1]!.labels = live.repositories[1]!.labels.filter((label) => label !== 'needs-human');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'label_missing', label: 'needs-human', labelName: 'needs-human', repository: 'sofuji' },
    ]);
  });

  it('label_missing honours exclude:', () => {
    const excluded = mutatedSchema((raw) => {
      raw.labels.find((label) => label['key'] === 'autorelease-tagged')!['exclude'] = ['sofuji'];
    });
    const live = cleanLive();
    live.repositories[1]!.labels = live.repositories[1]!.labels.filter((label) => label !== 'autorelease: tagged');
    expect(diffSchema(excluded, live)).toEqual([]);
  });

  it('undeclared_project_field — a custom project field nothing declares; system fields are not custom', () => {
    const live = cleanLive();
    live.projectFields.push({ name: 'Size', dataType: 'SINGLE_SELECT', options: [{ name: 'Big' }] }, { name: 'Milestone', dataType: 'MILESTONE' });
    expect(diffSchema(spec, live)).toEqual([{ kind: 'undeclared_project_field', name: 'Size', dataType: 'SINGLE_SELECT' }]);
  });

  it('undeclared_issue_field — an organization issue field nothing declares', () => {
    const live = cleanLive();
    live.issueFields.push({ name: 'Customer', dataType: 'TEXT' });
    expect(diffSchema(spec, live)).toEqual([{ kind: 'undeclared_issue_field', name: 'Customer', dataType: 'TEXT' }]);
  });

  it('bot_label_missing — a label a bot configuration names does not exist in that repository', () => {
    const live = cleanLive();
    live.botLabels.push(
      { repository: 'sofuji', source: '.github/dependabot.yml', label: 'ci' },
      { repository: 'sofuji', source: '.github/dependabot.yml', label: 'ci' },
    );
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'bot_label_missing', repository: 'sofuji', source: '.github/dependabot.yml', labelName: 'ci' },
    ]);
  });

  it('reports no undeclared LABEL — a repository label nothing declares is not drift (D18)', () => {
    const live = cleanLive();
    live.repositories[0]!.labels.push('needs-decision', 'watch', 'wontfix');
    expect(diffSchema(spec, live)).toEqual([]);
  });

  it('does not judge a surface the caller did not read — the hub passes fields only', () => {
    const { projectFields, issueFields } = cleanLive();
    expect(diffSchema(spec, { projectFields, issueFields })).toEqual([]);
    // One declared project field is left since step 4.3 relocated the other three: `Status`.
    expect(diffSchema(spec, { projectFields: [], issueFields })).toHaveLength(1);
  });

  it('does not judge a declared field whose own surface was not read', () => {
    const { projectFields, issueFields } = cleanLive();
    expect(diffSchema(spec, { projectFields })).toEqual([]);
    expect(diffSchema(spec, { issueFields })).toEqual([]);
  });

  it('resolves a project single-select past an empty projection of an issue field sharing its name', () => {
    const live = cleanLive();
    live.projectFields.unshift({ name: 'Priority', dataType: 'SINGLE_SELECT', options: [] });
    expect(diffSchema(spec, live)).toEqual([]);
  });
});

describe('pending mode (D17)', () => {
  const base = loadSchema();

  // Since step 4.3 three fields pin to the issue types, and `pinned_to` must name a DECLARED
  // type — so a fixture that drops a type has to unpin it too, or the schema will not load.
  const removeIssueType = (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0], key: string): void => {
    raw.issue_types = raw.issue_types.filter((type) => type['key'] !== key);
    for (const field of raw.fields) {
      if (Array.isArray(field['pinned_to'])) field['pinned_to'] = field['pinned_to'].filter((pin) => pin !== key);
    }
  };

  it('tolerates an added field, an added option and an added label when the branch adds them', () => {
    const branch = mutatedSchema((raw) => {
      raw.fields.push({ name: 'Customer', key: 'customer', location: 'issue_field', type: 'text', verify: 'exists' });
      rawStatus(raw).options.push({ name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] });
      raw.labels.push({ name: 'awaiting-customer', key: 'awaiting-customer', scope: 'all', color: 'D93F0B', verify: 'exists', applied_by: ['hand'] });
    });
    const live = cleanLive();
    const findings = diffSchema(branch, live);
    expect(findings.map((finding) => finding.kind).sort()).toEqual([
      'label_missing',
      'label_missing',
      'option_missing',
      'unresolved',
    ]);
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base, branch }) });
    expect(drift).toEqual([]);
    expect(tolerated).toHaveLength(4);
  });

  it('reports the same absences when the branch does not add them — strict against its own base', () => {
    const branch = mutatedSchema((raw) => {
      raw.fields.push({ name: 'Customer', key: 'customer', location: 'issue_field', type: 'text', verify: 'exists' });
      rawStatus(raw).options.push({ name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] });
      raw.labels.push({ name: 'awaiting-customer', key: 'awaiting-customer', scope: 'all', color: 'D93F0B', verify: 'exists', applied_by: ['hand'] });
    });
    const findings = diffSchema(branch, cleanLive());
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base: branch, branch }) });
    expect(tolerated).toEqual([]);
    expect(drift).toHaveLength(4);
  });

  // Every field the shipped schema declares is one this package's code reads by key, so none
  // of them can be removed or re-keyed in a fixture: `parseSchema` refuses the result. Until
  // step 4.12a these tests borrowed `Target date`, which nothing read — and deleting it took
  // them with it. They now declare the field they are about to remove, in a base of their own,
  // and the live store carries it to match.
  const removable = { name: 'Customer', key: 'customer', location: 'issue_field', type: 'text', verify: 'exists' } as const;
  const baseWithRemovable = (): ReturnType<typeof loadSchema> => mutatedSchema((raw) => void raw.fields.push({ ...removable }));
  const liveWithRemovable = (): LiveStore => {
    const live = cleanLive();
    live.issueFields = [...live.issueFields, { name: 'Customer', dataType: 'TEXT' }];
    return live;
  };
  // The same holds for Status options: since galanov-and-co/gco-portfolio#151 `Done` is the
  // terminal pick, so every shipped option is one a verb or the verify reads. The option these
  // tests remove is declared in a base of their own, and the live store carries it to match —
  // the removal shape the tests assert is unchanged, only the option removed is.
  const removableOption = { name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] };
  const baseWithRemovableOption = (): ReturnType<typeof loadSchema> =>
    mutatedSchema((raw) => void rawStatus(raw).options.push({ ...removableOption }));
  const withLiveOption = (live: LiveStore): LiveStore => {
    const status = live.projectFields?.find((field) => field.name === 'Status');
    status!.options = [...status!.options!, { name: 'In Review' }];
    return live;
  };

  it('never tolerates a removal', () => {
    const base = mutatedSchema((raw) => {
      raw.fields.push({ ...removable });
      rawStatus(raw).options.push({ ...removableOption });
    });
    const branch = loadSchema();
    const findings = diffSchema(branch, withLiveOption(liveWithRemovable()));
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base, branch }) });
    expect(tolerated).toEqual([]);
    expect(drift).toEqual([
      { kind: 'option_extra', field: 'status', fieldName: 'Status', optionName: 'In Review' },
      { kind: 'undeclared_issue_field', name: 'Customer', dataType: 'TEXT' },
    ]);
  });

  it('never tolerates a change — a renamed option keeps its key, so it is not an addition', () => {
    const branch = mutatedSchema((raw) => {
      rawStatus(raw).options[4]!['name'] = 'Parked';
    });
    const findings = diffSchema(branch, cleanLive());
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base, branch }) });
    expect(tolerated).toEqual([]);
    expect(drift.map((finding) => finding.kind)).toEqual(['option_missing', 'option_extra']);
  });

  describe('removals — reported while the store still carries the object (D17)', () => {
    it('a removed field still live is reported', () => {
      const { drift, tolerated } = diffPending({ base: baseWithRemovable(), branch: loadSchema(), live: liveWithRemovable() });
      expect(tolerated).toEqual([]);
      expect(drift).toEqual([
        { kind: 'undeclared_issue_field', name: 'Customer', dataType: 'TEXT' },
        { kind: 'removed', surface: 'issue_field', key: 'customer', name: 'Customer' },
      ]);
    });

    it('a removed field already deleted from the store is consistent, not a finding', () => {
      expect(diffPending({ base: baseWithRemovable(), branch: loadSchema(), live: cleanLive() })).toEqual({ drift: [], tolerated: [] });
    });

    it('a removed option still live is reported', () => {
      const { drift } = diffPending({ base: baseWithRemovableOption(), branch: loadSchema(), live: withLiveOption(cleanLive()) });
      expect(drift).toEqual([
        { kind: 'option_extra', field: 'status', fieldName: 'Status', optionName: 'In Review' },
        { kind: 'removed', surface: 'option', key: 'status/in-review', name: 'Status: In Review' },
      ]);
    });

    it('a removed option already deleted from the store is consistent, not a finding', () => {
      expect(diffPending({ base: baseWithRemovableOption(), branch: loadSchema(), live: cleanLive() })).toEqual({ drift: [], tolerated: [] });
    });

    it('a removed issue type still live is reported', () => {
      const branch = mutatedSchema((raw) => {
        removeIssueType(raw, 'bug');
      });
      const { drift } = diffPending({ base, branch, live: cleanLive() });
      expect(drift).toEqual([{ kind: 'removed', surface: 'issue_type', key: 'bug', name: 'Bug' }]);
    });

    it('a removed issue type already gone from the organization is consistent', () => {
      const branch = mutatedSchema((raw) => {
        removeIssueType(raw, 'bug');
      });
      const live = cleanLive();
      live.issueTypes = live.issueTypes.filter((type) => type.name !== 'Bug');
      expect(diffPending({ base, branch, live }).drift).toEqual([]);
    });

    it('a removed label still live in any repository is reported, naming where', () => {
      const branch = mutatedSchema((raw) => {
        raw.labels = raw.labels.filter((label) => label['key'] !== 'dependencies');
      });
      const live = cleanLive();
      live.repositories[0]!.labels = live.repositories[0]!.labels.filter((label) => label !== 'dependencies');
      const { drift } = diffPending({ base, branch, live });
      expect(drift).toEqual([
        { kind: 'removed', surface: 'label', key: 'dependencies', name: 'dependencies', repositories: ['sofuji'] },
      ]);
    });

    it('a removed label absent from every repository is tolerated', () => {
      const branch = mutatedSchema((raw) => {
        raw.labels = raw.labels.filter((label) => label['key'] !== 'dependencies');
      });
      const live = cleanLive();
      for (const repository of live.repositories) repository.labels = repository.labels.filter((label) => label !== 'dependencies');
      expect(diffPending({ base, branch, live })).toEqual({ drift: [], tolerated: [] });
    });

    it('judges no removal on a surface the caller did not read', () => {
      const branch = mutatedSchema((raw) => {
        raw.labels = raw.labels.filter((label) => label['key'] !== 'dependencies');
        removeIssueType(raw, 'bug');
      });
      const { projectFields, issueFields } = cleanLive();
      expect(diffPending({ base, branch, live: { projectFields, issueFields } }).drift).toEqual([]);
    });
  });

  describe('key-only renames — reported as a key change, not a removal (D17)', () => {
    it('a base field whose key changed while its name and location stayed the same is a key_changed finding', () => {
      const branch = mutatedSchema((raw) => void raw.fields.push({ ...removable, key: 'client' }));
      const { drift, tolerated } = diffPending({ base: baseWithRemovable(), branch, live: liveWithRemovable() });
      expect(tolerated).toEqual([]);
      expect(drift).toEqual([
        { kind: 'key_changed', surface: 'issue_field', fromKey: 'customer', toKey: 'client', name: 'Customer' },
      ]);
    });
  });

  describe('relocations — identity is the key, location is compared separately', () => {
    // Step 4.3 IS the relocation, and it has landed: the shipped schema already carries
    // `Priority` on the organization. So the base is the schema as it stood BEFORE the move
    // and the branch is what shipped — the real pending window, read against a store that
    // still carries the project field and not yet the issue one.
    const unrelocate = (raw: Parameters<Parameters<typeof mutatedSchema>[0]>[0], key: string): void => {
      const field = raw.fields.find((one) => one['key'] === key)!;
      field['location'] = 'project_field';
      delete field['pinned_to'];
    };

    /** `cleanLive()` rewound: the named field still on the project, not yet on the organization. */
    function liveBefore(name: string): Required<LiveStore> {
      const live = cleanLive();
      live.projectFields.push(live.issueFields.find((field) => field.name === name)!);
      live.issueFields = live.issueFields.filter((field) => field.name !== name);
      return live;
    }

    const priorityBase = mutatedSchema((raw) => unrelocate(raw, 'priority'));

    it('tolerates a pure relocation whose new object does not exist yet and whose old one still stands', () => {
      const { drift, tolerated } = diffPending({ base: priorityBase, branch: spec, live: liveBefore('Priority') });
      expect(drift).toEqual([]);
      expect(tolerated).toEqual([{ kind: 'unresolved', surface: 'issue_field', key: 'priority', name: 'Priority' }]);
    });

    it('reports the same relocation in strict mode', () => {
      expect(diffSchema(spec, liveBefore('Priority'))).toEqual([
        { kind: 'unresolved', surface: 'issue_field', key: 'priority', name: 'Priority' },
      ]);
    });

    it('tolerates the old object on the other surface, relocating an issue field to the project', () => {
      const branch = mutatedSchema((raw) => {
        raw.fields.find((field) => field['key'] === 'groomed')!['location'] = 'project_field';
      });
      const { drift, tolerated } = diffPending({ base, branch, live: cleanLive() });
      expect(drift).toEqual([]);
      expect(tolerated).toEqual([
        { kind: 'unresolved', surface: 'project_field', key: 'groomed', name: 'Groomed' },
        { kind: 'undeclared_issue_field', name: 'Groomed', dataType: 'DATE' },
      ]);
    });

    it('reports a relocation carrying an option change in pending mode', () => {
      const branch = mutatedSchema((raw) => {
        raw.fields.find((field) => field['key'] === 'priority')!.options!.push({ name: 'P4', key: 'p4', written_by: ['set --priority'] });
      });
      const { drift, tolerated } = diffPending({ base: priorityBase, branch, live: liveBefore('Priority') });
      expect(tolerated).toEqual([]);
      expect(drift).toEqual([{ kind: 'unresolved', surface: 'issue_field', key: 'priority', name: 'Priority' }]);
    });

    it('reports a relocation carrying a type change in pending mode', () => {
      const groomedBase = mutatedSchema((raw) => unrelocate(raw, 'groomed'));
      const branch = mutatedSchema((raw) => {
        raw.fields.find((field) => field['key'] === 'groomed')!['type'] = 'text';
      });
      expect(diffPending({ base: groomedBase, branch, live: liveBefore('Groomed') }).drift).toEqual([
        { kind: 'unresolved', surface: 'issue_field', key: 'groomed', name: 'Groomed' },
      ]);
    });
  });
});
