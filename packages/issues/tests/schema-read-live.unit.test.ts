// The GraphQL request text `readLiveStore` builds for the organization surface
// (galanov-and-co/gco-devkit#463): the option fragment must ask for `description` so `schema verify` can
// compare it, the way the project-field query already does.

import { describe, expect, it } from 'vitest';

import { buildOrganizationQuery, buildProjectFieldsQuery } from '../src/schema/read-live.js';

describe('buildOrganizationQuery', () => {
  it('requests description on the organization issue-field single-select options', () => {
    const query = buildOrganizationQuery({ owner: 'galanov-and-co' });
    expect(query).toContain('... on IssueFieldSingleSelect { id name dataType options { name description } }');
  });
});

describe('buildProjectFieldsQuery', () => {
  it('still requests description on the project single-select options (unchanged by this fix)', () => {
    const query = buildProjectFieldsQuery({ owner: 'galanov-and-co', projectNumber: 1 });
    expect(query).toContain('... on ProjectV2SingleSelectField { options { id name color description } }');
  });
});
