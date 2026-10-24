// `issues schema verify` and `issues schema apply` through `main`, against the schema double:
// exit codes asserted, not only messages.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EXIT_CANNOT_RUN, EXIT_OK, EXIT_REFUSED, type GhResult } from '../src/gh.js';
import { parseSchema, SchemaError } from '../src/schema/load.js';
import { mutations, refusedReply } from './helpers.js';
import { cleanStore, runSchema, type Store } from './schema-double.js';
import { rawStatus, schemaText } from './schema-fixtures.js';

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(path.join(tmpdir(), 'gco-issues-schema-'));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

/** Write a schema text into the sandbox and return its path. */
function schemaFile(text: string): string {
  const file = path.join(sandbox, 'issue-schema.yaml');
  writeFileSync(file, text);
  return file;
}

const DRIFT: Array<[string, (store: Store) => void, RegExp]> = [
  [
    'unresolved',
    (store) => {
      store.issueTypes = store.issueTypes.filter((name) => name !== 'Feature');
    },
    /unresolved: issue type `Feature` — schema: declared · live: absent/,
  ],
  [
    'option_missing',
    (store) => {
      const status = store.projectFields.find((field) => field.name === 'Status');
      status!.options = status!.options!.filter((option) => option.name !== 'Blocked');
    },
    /option_missing: `Status` option `Blocked` — schema: declared · live: absent/,
  ],
  [
    'option_extra',
    (store) => {
      store.issueFields.find((field) => field.name === 'Priority')!.options!.push({ name: 'P4' });
    },
    /option_extra: `Priority` option `P4` — schema: not declared · live: present/,
  ],
  [
    'option_description_mismatch',
    (store) => {
      const p0 = store.issueFields.find((field) => field.name === 'Priority')!.options!.find((option) => option.name === 'P0')!;
      p0.description = null;
    },
    /option_description_mismatch: `Priority` option `P0` — schema: "Live exposure or portfolio-wide stoppage, now — or the operator's explicit call" · live: absent/,
  ],
  [
    'label_missing',
    (store) => {
      store.repositories[2]!.labels = store.repositories[2]!.labels.filter((label) => label !== 'bot');
    },
    /label_missing: gco-devkit label `bot` — schema: declared \(scope: all\) · live: absent/,
  ],
  [
    'undeclared_project_field',
    (store) => {
      store.projectFields.push({ __typename: 'ProjectV2Field', id: 'PVTF_size', name: 'Size', dataType: 'NUMBER' });
    },
    /undeclared_project_field: `Size` \(NUMBER\) — schema: not declared · live: present/,
  ],
  [
    'undeclared_issue_field',
    (store) => {
      store.issueFields.push({ __typename: 'IssueFieldText', id: 'IF_x', name: 'Customer', dataType: 'TEXT' });
    },
    /undeclared_issue_field: `Customer` \(TEXT\) — schema: not declared · live: present/,
  ],
  [
    'bot_label_missing',
    (store) => {
      store.repositories[0]!.files = { dependabot: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    labels: ["dependencies", "ci"]\n' };
    },
    /bot_label_missing: gco-portfolio label `ci` — named by: .github\/dependabot.yml · live: absent/,
  ],
];

describe('schema verify', () => {
  it('exits 0 on a store that matches, reading one request per surface', async () => {
    const { code, text, calls } = await runSchema(['schema', 'verify'], cleanStore());
    expect(code).toBe(EXIT_OK);
    expect(text).toContain('match — the store is what the schema declares.');
    // Three schema surfaces — the project's in two requests, its fields apart from its built-in
    // workflows (galanov-and-co/gco-devkit#577) — plus one page of project items for the
    // status-drift check (galanov-and-co/gco-portfolio#151); a drift-free board costs no
    // timeline read.
    expect(calls).toHaveLength(5);
    expect(mutations(calls)).toEqual([]);
  });

  it.each(DRIFT)('exits 1 on %s, naming both sides', async (_kind, breakStore, line) => {
    const store = cleanStore();
    breakStore(store);
    const { code, text, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toMatch(line);
    expect(mutations(calls)).toEqual([]);
  });

  it('exits 2 when gh fails', async () => {
    const store = cleanStore();
    store.fail = () => ({ code: 1, stdout: '', stderr: 'gh: HTTP 401: Bad credentials' });
    const { code, text } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('could not read organization galanov-and-co');
    expect(text).toContain('gh: HTTP 401: Bad credentials');
  });

  // galanov-and-co/gco-devkit#577: the project read's refusal carries GitHub's cause and asserts
  // no permission it did not establish — "Could not resolve" is also what a wrong number says.
  it.each([
    [
      'GitHub refuses it',
      (): Partial<GhResult> =>
        refusedReply({ organization: { projectV2: null } }, [{ path: 'organization', message: 'Could not resolve to a ProjectV2 with the number 6.' }]),
      ['  GitHub: Could not resolve to a ProjectV2 with the number 6.', '  `gh` exited 1.'],
    ],
    [
      'it comes back null with no error',
      (): Partial<GhResult> => ({ code: 0, stdout: JSON.stringify({ data: { organization: { projectV2: null } } }) }),
      ['  GitHub returned no project fields and gave no cause.'],
    ],
    [
      'gh returns no data',
      (): Partial<GhResult> => ({ code: 1, stdout: '', stderr: 'gh: HTTP 502: Bad Gateway' }),
      ['  `gh` exited 1.', '    gh: HTTP 502: Bad Gateway'],
    ],
  ])('exits 2 on a project fields read where %s, with GitHub\'s cause and no guessed permission', async (_what, answer, cause) => {
    const store = cleanStore();
    store.fail = (call) => (call.query.includes('fields(first: 50)') ? answer() : undefined);
    const { code, lines, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(lines).toEqual(['issues schema: could not read the fields of project galanov-and-co/6, so nothing was compared.', ...cause]);
    expect(calls.some((call) => call.query.includes('workflows('))).toBe(false);
  });

  it('exits 2 on a truncated listing rather than calling what sat past the page missing', async () => {
    const store = cleanStore();
    store.totals = { repositories: 101 };
    const { code, text } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('repositories listed 3 of 101');
  });

  it.each([
    ['organization issue fields', { issueFields: 51 }, 'organization issue fields listed 3 of 51'],
    ['organization issue types', { issueTypes: 26 }, 'organization issue types listed 3 of 26'],
    ['project fields', { projectFields: 51 }, 'project fields listed'],
    ["a repository's labels", { labels: { 'gco-wiki': 101 } }, "gco-wiki's labels listed 8 of 101"],
  ])('exits 2 on truncated %s, comparing nothing', async (_what, totals, message) => {
    const store = cleanStore();
    store.totals = totals;
    const { code, text } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(message);
    expect(text).not.toContain('drift');
    expect(text).not.toContain('match');
  });

  it.each([
    ['organization issue fields', { issueFields: null }],
    ['organization issue types', { issueTypes: null }],
    ['project fields', { projectFields: null }],
    ['repositories', { repositories: null }],
    ["gco-devkit's labels", { labels: { 'gco-devkit': null } }],
  ])('fails closed when %s come back without a totalCount', async (what, totals) => {
    const store = cleanStore();
    store.totals = totals;
    const { code, text } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(`${what} came back without a totalCount`);
  });

  it('exits 2 when --schema names a file that is not a valid schema', async () => {
    const file = schemaFile(schemaText((raw) => {
      raw.labels[0]!['applied_by'] = ['hub'];
    }));
    const { code, text } = await runSchema(['schema', 'verify', '--schema', file], cleanStore());
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toMatch(/\/labels\/0\/applied_by\/0 must match pattern/);
  });

  it('verifies the file --schema names, not the bundled one', async () => {
    const file = schemaFile(schemaText((raw) => {
      raw.issue_types.push({ name: 'Epic', key: 'epic', verify: 'exists' });
    }));
    const { code, text } = await runSchema(['schema', 'verify', '--schema', file], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('unresolved: issue type `Epic`');
  });

  it('checks the labels a Renovate local> preset names, reading the preset once', async () => {
    const store = cleanStore();
    const extending = '{ "extends": ["local>galanov-and-co/gco-devkit//configs/renovate/default"] }';
    store.repositories[0]!.files = { renovate: extending };
    store.repositories[1]!.files = { renovate: extending };
    store.presets['galanov-and-co/gco-devkit/configs/renovate/default.json'] = '{ "labels": ["dependencies", "bot", "renovate"] }';
    const { code, text, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(calls).toHaveLength(6); // the three surfaces (the project's in two requests), the preset, one page of items
    expect(text).toContain(
      'bot_label_missing: gco-portfolio label `renovate` — named by: renovate.json → local>galanov-and-co/gco-devkit//configs/renovate/default · live: absent',
    );
    expect(text).toContain('bot_label_missing: gco-wiki label `renovate`');
  });

  it('reads release-please labels, and notes a bot config that does not parse without failing', async () => {
    const store = cleanStore();
    store.repositories[0]!.files = { releasePlease: '{ "extra-label": "bot, release" }', renovate: '{ not json' };
    const { code, text } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('bot_label_missing: gco-portfolio label `release` — named by: .github/release-please-config.json');
    expect(text).not.toContain('label `bot` — named by');
    expect(text).toMatch(/note: gco-portfolio: renovate.json does not parse/);
  });

  it('reads dependabot.yaml, renovate.json5, .renovaterc and .renovaterc.json in the same one request', async () => {
    const store = cleanStore();
    store.repositories[0]!.files = { dependabotYaml: 'version: 2\nupdates:\n  - package-ecosystem: npm\n    labels: ["from-yaml"]\n' };
    store.repositories[1]!.files = {
      renovateJson5: '{\n  // JSON5: a comment, an unquoted key and a trailing comma\n  labels: ["from-json5"],\n}',
      renovaterc: '{ "labels": ["from-rc"] }',
    };
    store.repositories[2]!.files = { renovatercJson: '{ "addLabels": ["from-rc-json"] }' };
    const { code, text, calls } = await runSchema(['schema', 'verify'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(calls).toHaveLength(5); // the three surfaces (the project's in two requests) and one page of items: the config files ride the repositories request
    expect(text).toContain('bot_label_missing: gco-portfolio label `from-yaml` — named by: .github/dependabot.yaml');
    expect(text).toContain('bot_label_missing: gco-wiki label `from-json5` — named by: renovate.json5');
    expect(text).toContain('bot_label_missing: gco-wiki label `from-rc` — named by: .renovaterc');
    expect(text).toContain('bot_label_missing: gco-devkit label `from-rc-json` — named by: .renovaterc.json');
  });

  it('refuses a missing or unknown subcommand, and a stray word', async () => {
    for (const argv of [['schema'], ['schema', 'check'], ['schema', 'verify', 'now']]) {
      const { code, calls } = await runSchema(argv, cleanStore());
      expect(code, argv.join(' ')).toBe(EXIT_REFUSED);
      expect(calls).toEqual([]);
    }
  });

  it('refuses --apply on verify: verify never writes', async () => {
    const { code, calls } = await runSchema(['schema', 'verify', '--apply'], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(calls).toEqual([]);
  });
});

describe('schema verify --pending <base-ref>', () => {
  /** A branch that adds a label, an option and a field, verified against the store. */
  function addingBranch(): string {
    return schemaText((raw) => {
      raw.fields.push({ name: 'Customer', key: 'customer', location: 'issue_field', type: 'text', verify: 'exists' });
      rawStatus(raw).options.push({ name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] });
      raw.labels.push({ name: 'awaiting-customer', key: 'awaiting-customer', scope: 'all', color: 'D93F0B', verify: 'exists' });
    });
  }

  it('exits 0 when every absence is an addition the branch makes, and lists them as pending', async () => {
    const file = schemaFile(addingBranch());
    const { code, text, gitCalls } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], cleanStore(), {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_OK);
    expect(gitCalls).toEqual([{ args: ['show', 'origin/main:./issue-schema.yaml'], cwd: sandbox }]);
    expect(text.match(/pending \(this branch adds or moves it\)/g)).toHaveLength(5); // field, option, label × 3 repos
  });

  it('exits 1 on the same branch without --pending — strict mode tolerates nothing', async () => {
    const file = schemaFile(addingBranch());
    const { code } = await runSchema(['schema', 'verify', '--schema', file], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
  });

  it('exits 1 when the base already declared what is absent — nothing the branch added', async () => {
    const file = schemaFile(addingBranch());
    const { code, text } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], cleanStore(), {
      base: addingBranch(),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).not.toContain('pending (this branch adds or moves it)');
  });

  it('exits 1 on a removal, which pending never tolerates', async () => {
    // Every shipped Status option is now read by code (`Done` is the terminal pick since
    // galanov-and-co/gco-portfolio#151), so the base declares the option the branch removes,
    // and the store carries it: the same removal, of a different option.
    const store = cleanStore();
    store.projectFields.find((field) => field.name === 'Status')!.options!.push({ id: 'opt_in_review', name: 'In Review' });
    const { code, text } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], store, {
      base: schemaText((raw) => {
        rawStatus(raw).options.push({ name: 'In Review', key: 'in-review', color: 'GRAY', written_by: ['hand'] });
      }),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('option_extra: `Status` option `In Review`');
  });

  it('exits 1 on a removed label still live, naming where it stands', async () => {
    const file = schemaFile(schemaText((raw) => {
      raw.labels = raw.labels.filter((label) => label['key'] !== 'dependencies');
    }));
    const { code, text } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], cleanStore(), {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain(
      'removed: label `dependencies` — base: declared · branch: not declared · live: present in gco-portfolio, gco-wiki, gco-devkit',
    );
  });

  it('exits 0 on a removed label already absent from every repository', async () => {
    const file = schemaFile(schemaText((raw) => {
      raw.labels = raw.labels.filter((label) => label['key'] !== 'dependencies');
    }));
    const store = cleanStore();
    for (const repository of store.repositories) repository.labels = repository.labels.filter((label) => label !== 'dependencies');
    const { code } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], store, { base: schemaText() });
    expect(code).toBe(EXIT_OK);
  });

  it('exits 1 on a removed issue type still live', async () => {
    const file = schemaFile(schemaText((raw) => {
      // Three fields pin to the issue types since step 4.3, and `pinned_to` must name a
      // declared type — so the branch that drops `feature` has to unpin it as well.
      raw.issue_types = raw.issue_types.filter((type) => type['key'] !== 'feature');
      for (const field of raw.fields) {
        if (Array.isArray(field['pinned_to'])) field['pinned_to'] = field['pinned_to'].filter((pin) => pin !== 'feature');
      }
    }));
    const { code, text } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], cleanStore(), {
      base: schemaText(),
    });
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('removed: issue type `Feature`');
  });

  // Step 4.3's relocation of `Effort` HAS landed, so the branch under test is the shipped
  // schema and the base is the schema as it stood before the move — read against the store
  // as it stands mid-window: the project field is still there and the issue field is not.
  it('exits 0 on a pure relocation before the new field exists, and 1 on the same branch in strict mode', async () => {
    const base = schemaText((raw) => {
      const effort = raw.fields.find((field) => field['key'] === 'effort')!;
      effort['location'] = 'project_field';
      delete effort['pinned_to'];
    });
    const file = schemaFile(schemaText());
    const beforeTheMove = (): ReturnType<typeof cleanStore> => {
      const store = cleanStore();
      const effort = store.issueFields.find((field) => field.name === 'Effort')!;
      store.issueFields = store.issueFields.filter((field) => field.name !== 'Effort');
      store.projectFields.push({
        __typename: 'ProjectV2SingleSelectField',
        id: 'PVTF_effort',
        name: effort.name,
        dataType: effort.dataType,
        options: (effort.options ?? []).map((option) => ({ id: `opt_${option.name.toLowerCase()}`, name: option.name })),
      });
      return store;
    };
    const pending = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/main'], beforeTheMove(), { base });
    expect(pending.code).toBe(EXIT_OK);
    expect(pending.text).toContain('pending (this branch adds or moves it): unresolved: issue field `Effort`');
    const strict = await runSchema(['schema', 'verify', '--schema', file], beforeTheMove());
    expect(strict.code).toBe(EXIT_REFUSED);
  });

  it('loads a base the branch code would refuse: the base is checked against the JSON Schema and key rules, not writers', async () => {
    // The base names a writer flag this branch's `set` does not accept — as if the branch had
    // removed it. The JSON Schema admits the shape, so the base loads and verify runs.
    const base = schemaText((raw) => {
      raw.fields.find((field) => field['key'] === 'effort')!.options![0]!['written_by'] = ['set --effort --parent'];
    });
    expect(() => parseSchema({ text: base, source: 'base' })).toThrow(SchemaError);
    const { code } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], cleanStore(), {
      base,
    });
    expect(code).toBe(EXIT_OK);
  });

  it('still refuses a base that breaks the JSON Schema', async () => {
    const base = schemaText((raw) => {
      raw.labels[0]!['applied_by'] = ['hub'];
    });
    const { code, text } = await runSchema(['schema', 'verify', '--schema', schemaFile(schemaText()), '--pending', 'origin/main'], cleanStore(), {
      base,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toMatch(/origin\/main:\.\/issue-schema\.yaml is not a valid issue schema/);
  });

  it('exits 2 when the base ref cannot be read, before any gh call', async () => {
    const file = schemaFile(addingBranch());
    const { code, text, calls } = await runSchema(['schema', 'verify', '--schema', file, '--pending', 'origin/nope'], cleanStore(), {
      base: null,
    });
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain("fatal: invalid object name 'origin/nope'.");
    expect(calls).toEqual([]);
  });

  it('refuses --pending with no ref', async () => {
    const { code } = await runSchema(['schema', 'verify', '--pending'], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
  });
});

describe('schema apply', () => {
  /** A store missing two labels, carrying one undeclared field, and missing one Status option. */
  function driftingStore(): Store {
    const store = cleanStore();
    store.repositories[1]!.labels = store.repositories[1]!.labels.filter((label) => label !== 'autorelease: pending');
    store.repositories[2]!.labels = store.repositories[2]!.labels.filter((label) => label !== 'needs-triage');
    store.projectFields.push({ __typename: 'ProjectV2Field', id: 'PVTF_size', name: 'Size', dataType: 'NUMBER' });
    const status = store.projectFields.find((field) => field.name === 'Status');
    status!.options = status!.options!.filter((option) => option.name !== 'Watch');
    return store;
  }

  it('dry run: prints the plan, issues no mutation, exits 1 while it leaves a finding it will not change', async () => {
    const { code, text, calls } = await runSchema(['schema', 'apply'], driftingStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('dry run — nothing is written; pass --apply to act');
    expect(text).toContain('create label `autorelease: pending` in gco-wiki');
    expect(text).toContain('create label `needs-triage` in gco-devkit');
    expect(text).toContain('project field `Size` is undeclared; apply never removes it');
    expect(text).toMatch(/option `Watch` on `Status` is missing: NOT added/);
  });

  it('--apply issues exactly the creations the diff named, in one aliased request, and exits 1 on what remains', async () => {
    const { code, text, calls } = await runSchema(['schema', 'apply', '--apply'], driftingStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(text).toContain('2 finding(s) apply did not change remain');
    const sent = mutations(calls);
    expect(sent).toHaveLength(1);
    const created = [...(sent[0]?.query ?? '').matchAll(/createLabel\(input: \{ repositoryId: "([^"]+)", name: "([^"]+)"/g)].map(
      ([, repository, name]) => `${repository} ${name}`,
    );
    expect(created).toEqual(['R_gco-devkit needs-triage', 'R_gco-wiki autorelease: pending']); // schema order
    expect(text).toContain('done: create label `needs-triage` in gco-devkit');
  });

  it('never attempts a rename, delete, reorder or option replacement', async () => {
    const { calls } = await runSchema(['schema', 'apply', '--apply'], driftingStore());
    const sent = mutations(calls).map((call) => call.query).join('\n');
    for (const name of ['delete', 'update', 'remove', 'clear']) expect(sent.toLowerCase()).not.toContain(name);
  });

  it('--apply with nothing creatable and a refused option add exits 1 and issues no mutation', async () => {
    const store = cleanStore();
    const status = store.projectFields.find((field) => field.name === 'Status');
    status!.options = status!.options!.filter((option) => option.name !== 'Watch');
    const { code, text, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('option `Watch` on `Status` is missing: NOT added');
  });

  it('refuses an option add on an issue field too, issuing no mutation', async () => {
    const file = schemaFile(schemaText((raw) => {
      raw.fields.push({
        name: 'Severity',
        key: 'severity',
        location: 'issue_field',
        type: 'single_select',
        verify: 'exact',
        options: [{ name: 'High', key: 'high' }, { name: 'Low', key: 'low' }],
      });
    }));
    const store = cleanStore();
    store.issueFields.push({ __typename: 'IssueFieldSingleSelect', id: 'IF_sev', name: 'Severity', dataType: 'SINGLE_SELECT', options: [{ name: 'High' }] });
    const { code, text, calls } = await runSchema(['schema', 'apply', '--apply', '--schema', file], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('option `Low` on `Severity` is missing: NOT added');
  });

  it('creates a missing organization issue field with its options', async () => {
    const store = cleanStore();
    store.issueFields = store.issueFields.filter((field) => field.name !== 'Groomed');
    const { code, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_OK);
    expect(mutations(calls)[0]?.query).toContain('o0: createIssueField(input: { ownerId: "O_org", name: "Groomed", dataType: DATE })');
  });

  it.each([
    ['single_select', 'SINGLE_SELECT'],
    ['text', 'TEXT'],
    ['number', 'NUMBER'],
  ] as const)('reads back a created %s issue field before reporting it done', async (type, dataType) => {
    const file = schemaFile(schemaText((raw) => {
      raw.fields.push({
        name: 'Severity',
        key: 'severity',
        location: 'issue_field',
        type,
        verify: type === 'single_select' ? 'exact' : 'exists',
        ...(type === 'single_select' ? { options: [{ name: 'High', key: 'high' }] } : {}),
      });
    }));
    const { code, text, calls } = await runSchema(['schema', 'apply', '--apply', '--schema', file], cleanStore());
    expect(code).toBe(EXIT_OK);
    expect(mutations(calls)[0]?.query).toContain(`name: "Severity", dataType: ${dataType}`);
    expect(text).toContain('done: create organization issue field `Severity`');
  });

  it('an undeclared object alone produces a report line, no mutation, and exit 1', async () => {
    const store = cleanStore();
    store.issueFields.push({ __typename: 'IssueFieldText', id: 'IF_x', name: 'Customer', dataType: 'TEXT' });
    const { code, text, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_REFUSED);
    expect(mutations(calls)).toEqual([]);
    expect(text).toContain('organization issue field `Customer` is undeclared; apply never removes it');
  });

  it('exits 2 when GitHub refuses a creation, naming what landed and what did not', async () => {
    const store = driftingStore();
    store.refuseCreate = (segment) => segment.includes('needs-triage');
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('FAILED: create label `needs-triage` in gco-devkit — Name has already been taken (o0)');
    expect(text).toContain('1 of 2 landed; 0 not sent.');
    // failLoud's partial-write footer: what landed, then what did not.
    expect(text).toContain('Some of this WAS written, and nothing was saved locally:\n  - create label `autorelease: pending` in gco-wiki');
    expect(text).toMatch(/for reference:\n\n {2}create label `needs-triage` in gco-devkit$/);
  });

  it('exits 2 when GitHub accepts a creation but returns no created object — the 2026-09-16 Priority answer', async () => {
    const store = driftingStore();
    store.createdAs = (segment) => (segment.includes('needs-triage') ? { clientMutationId: null } : undefined);
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('FAILED: create label `needs-triage` in gco-devkit — GitHub answered without the created label');
    expect(text).not.toContain('done: create label `needs-triage`');
    expect(text).toContain('1 of 2 landed; 0 not sent.');
  });

  it("keeps GitHub's own error when a creation comes back without its object", async () => {
    const store = driftingStore();
    store.createdAs = (segment) => (segment.includes('needs-triage') ? { label: null } : undefined);
    store.createError = (segment) => (segment.includes('needs-triage') ? 'Resource not accessible by integration' : undefined);
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain(
      'FAILED: create label `needs-triage` in gco-devkit — GitHub answered without the created label; Resource not accessible by integration',
    );
  });

  it('exits 2 when the object GitHub returns is not the one apply asked for', async () => {
    const store = driftingStore();
    store.createdAs = (segment) => (segment.includes('needs-triage') ? { label: { id: 'LA_other', name: 'needs-human' } } : undefined);
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('FAILED: create label `needs-triage` in gco-devkit — GitHub returned label `needs-human`, not `needs-triage`');
  });

  it('exits 2 when an issue-field creation comes back with a null field', async () => {
    const store = cleanStore();
    store.issueFields = store.issueFields.filter((field) => field.name !== 'Groomed');
    store.createdAs = () => ({ clientMutationId: null, issueField: null });
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toMatch(/FAILED: create .*`Groomed`.* — GitHub answered without the created issue field/);
  });

  it('asks GitHub for the created object, not only clientMutationId', async () => {
    const { calls } = await runSchema(['schema', 'apply', '--apply'], driftingStore());
    const query = mutations(calls)[0]?.query ?? '';
    expect(query).toContain('{ label { id name } }');
    expect(query).not.toContain('clientMutationId');
  });

  it('exits 2 with a footer for creations, not issue text, when every creation fails', async () => {
    const store = driftingStore();
    store.refuseCreate = () => true;
    const { code, text } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_CANNOT_RUN);
    expect(text).toContain('Nothing was created, and nothing was saved locally. The creations below did not land —');
    expect(text).toContain('make them by hand:');
    expect(text).not.toContain('file it by hand');
    expect(text).not.toContain('item text');
  });

  it('batches 192 creations into four requests — 24 label-less repositories × the eight labels', async () => {
    const store = cleanStore();
    store.repositories = Array.from({ length: 24 }, (_, index) => ({ name: `repo-${index}`, labels: [] }));
    const { code, calls } = await runSchema(['schema', 'apply', '--apply'], store);
    expect(code).toBe(EXIT_OK);
    expect(mutations(calls)).toHaveLength(4);
  });

  it('refuses --pending: apply closes strict drift only', async () => {
    const { code, calls } = await runSchema(['schema', 'apply', '--pending', 'origin/main'], cleanStore());
    expect(code).toBe(EXIT_REFUSED);
    expect(calls).toEqual([]);
  });
});
