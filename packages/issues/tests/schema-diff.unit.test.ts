// `diffSchema(spec, live)`: one fixture per finding class, and a clean store returning none.

import { describe, expect, it } from 'vitest';

import { diffSchema, type LiveStore } from '../src/schema/diff.js';
import { loadSchema } from '../src/schema/load.js';
import { mutatedSchema } from './schema-fixtures.js';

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
      const p0 = priority.options!.find((option) => option['key'] === 'p0')!;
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
                    option.key === 'p0' ? 'a live description the schema never declared' : option.description!,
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
