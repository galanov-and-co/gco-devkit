// `diffSchema(spec, live)`: one fixture per finding class, a clean store returning none, and
// pending mode (D17).

import { describe, expect, it } from 'vitest';

import { diffSchema, partitionPending, pendingAdditions, type LiveStore } from '../src/schema/diff.js';
import { loadSchema } from '../src/schema/load.js';
import { mutatedSchema, rawStatus } from './schema-fixtures.js';

const spec = loadSchema();

/** A live store matching the shipped schema on every surface. */
function cleanLive(): Required<LiveStore> {
  return {
    projectFields: [
      { name: 'Title', dataType: 'TITLE' },
      { name: 'Labels', dataType: 'LABELS' },
      ...spec.fields
        .filter((field) => field.location === 'project_field')
        .map((field) => ({
          name: field.name,
          dataType: field.type.toUpperCase(),
          ...(field.options === undefined ? {} : { options: field.options.map((option) => ({ name: option.name })) }),
        })),
    ],
    issueFields: spec.fields
      .filter((field) => field.location === 'issue_field')
      .map((field) => ({ name: field.name, dataType: field.type.toUpperCase() })),
    issueTypes: spec.issueTypes.map((type) => ({ name: type.name })),
    repositories: ['gco-wiki', 'sofuji'].map((name) => ({ name, labels: spec.labels.map((label) => label.name) })),
    botLabels: [{ repository: 'gco-wiki', source: '.github/release-please-config.json', label: 'bot' }],
  };
}

describe('diffSchema', () => {
  it('returns no finding for a store that matches', () => {
    expect(diffSchema(spec, cleanLive())).toEqual([]);
  });

  it('unresolved — a declared field, issue type or project field that resolves to nothing', () => {
    const live = cleanLive();
    live.projectFields = live.projectFields.filter((field) => field.name !== 'Groomed');
    live.issueFields = live.issueFields.filter((field) => field.name !== 'Target date');
    live.issueTypes = live.issueTypes.filter((type) => type.name !== 'Bug');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'unresolved', surface: 'project_field', key: 'groomed', name: 'Groomed' },
      { kind: 'unresolved', surface: 'issue_field', key: 'target-date', name: 'Target date' },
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

  it('option_extra — an exact field carrying an undeclared option', () => {
    const live = cleanLive();
    live.projectFields.find((field) => field.name === 'Effort')!.options!.push({ name: 'XL' });
    expect(diffSchema(spec, live)).toEqual([{ kind: 'option_extra', field: 'effort', fieldName: 'Effort', optionName: 'XL' }]);
  });

  it('label_missing — a declared label absent from one scoped repository, named per repository', () => {
    const live = cleanLive();
    live.repositories[1]!.labels = live.repositories[1]!.labels.filter((label) => label !== 'autorelease: tagged');
    expect(diffSchema(spec, live)).toEqual([
      { kind: 'label_missing', label: 'autorelease-tagged', labelName: 'autorelease: tagged', repository: 'sofuji' },
    ]);
  });

  it('label_missing honours exclude:', () => {
    const excluded = mutatedSchema((raw) => {
      raw.labels[4]!['exclude'] = ['sofuji'];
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
    expect(diffSchema(spec, { projectFields: [], issueFields })).toHaveLength(4);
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

  it('tolerates an added field, an added option and an added label when the branch adds them', () => {
    const branch = mutatedSchema((raw) => {
      raw.fields.push({ name: 'Customer', key: 'customer', location: 'issue_field', type: 'text', verify: 'exists' });
      rawStatus(raw).options.push({ name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] });
      raw.labels.push({ name: 'needs-human', key: 'needs-human', scope: 'all', color: 'D93F0B', verify: 'exists', applied_by: ['hand'] });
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
      raw.labels.push({ name: 'needs-human', key: 'needs-human', scope: 'all', color: 'D93F0B', verify: 'exists', applied_by: ['hand'] });
    });
    const findings = diffSchema(branch, cleanLive());
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base: branch, branch }) });
    expect(tolerated).toEqual([]);
    expect(drift).toHaveLength(4);
  });

  it('never tolerates a removal', () => {
    const branch = mutatedSchema((raw) => {
      const status = rawStatus(raw);
      status.options = status.options.filter((option) => option['key'] !== 'watch');
      raw.fields = raw.fields.filter((field) => field['key'] !== 'target-date');
    });
    const findings = diffSchema(branch, cleanLive());
    const { drift, tolerated } = partitionPending({ findings, additions: pendingAdditions({ base, branch }) });
    expect(tolerated).toEqual([]);
    expect(drift).toEqual([
      { kind: 'option_extra', field: 'status', fieldName: 'Status', optionName: 'Watch' },
      { kind: 'undeclared_issue_field', name: 'Target date', dataType: 'DATE' },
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
});
