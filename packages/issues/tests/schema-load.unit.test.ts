// `loadSchema()` and the JSON Schema: the shipped file validates, and each vocabulary break
// fails with the offending path named.

import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import type * as Load from '../src/schema/load.js';
import { loadSchema, parseSchema, SCHEMA_PATH, SchemaError } from '../src/schema/load.js';
import { ROLES } from '../src/schema/types.js';
import { rawSchema, rawStatus, schemaText } from './schema-fixtures.js';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The problems a mutated schema is refused with. */
function problems(mutate: Parameters<typeof schemaText>[0]): string[] {
  try {
    parseSchema({ text: schemaText(mutate), source: 'fixture' });
  } catch (error) {
    if (error instanceof SchemaError) return error.problems;
    throw error;
  }
  return [];
}

describe('the shipped issue-schema.yaml', () => {
  it('validates against issue-schema.schema.json and loads', () => {
    const schema = loadSchema();
    expect(schema.organization).toBe('galanov-and-co');
    expect(schema.project.number).toBe(6);
    expect(schema.fields.map((field) => field.key)).toEqual([
      'status',
      'priority',
      'effort',
      'groomed',
    ]);
  });

  it('carries a key on every field, option, issue type and label, matching the pattern', () => {
    const raw = rawSchema();
    const entries = [
      ...raw.fields,
      ...raw.fields.flatMap((field) => field.options ?? []),
      ...raw.issue_types,
      ...raw.labels,
    ];
    for (const entry of entries) expect(entry['key'], String(entry['name'])).toMatch(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
  });

  it('writes the Priority band tests, with the operator clause on P0 and P1 only', () => {
    const priority = loadSchema().fields.find((field) => field.key === 'priority');
    expect(priority?.options?.map((option) => [option.key, option.description])).toEqual([
      ['p0', "Live exposure or portfolio-wide stoppage, now — or the operator's explicit call"],
      ['p1', "Severe but latent, or a control that is not where the portfolio believes — or the operator's call"],
      ['p2', 'Real friction or single-repo correctness'],
      ['p3', 'Correct to record; acting now buys little'],
    ]);
  });

  it('declares the ten-label target set and none of the retired labels', () => {
    const names = loadSchema().labels.map((label) => label.name);
    expect(names).toEqual(['needs-triage', 'from-human', 'from-agent', 'needs-human', 'no-issue', 'bot', 'dependencies', 'autorelease: pending', 'autorelease: tagged', 'language-qualification']);
    // `trivial` and `expo-sdk` are on this list as RETIRED, not as renamed-away: `no-issue`
    // replaces the first and nothing replaces the second, and both old names must stay absent.
    for (const retired of ['needs-decision', 'watch', 'trivial', 'expo-sdk', 'ci', 'bug', 'enhancement']) {
      expect(names).not.toContain(retired);
    }
  });

  it('gives the escalation marker `human-gated` and both exempting labels `pr-check-exempt`', () => {
    // The roles are what code selects on, so they are asserted here and not left to the one
    // consumer that happens to read them. `needs-human` carrying `human-gated` is what stops a
    // selection handing an agent an item a human still owes a decision on.
    const roles = Object.fromEntries(loadSchema().labels.map((label) => [label.key, label.roles]));
    expect(roles).toEqual({
      'needs-triage': [],
      'from-human': [],
      'from-agent': [],
      'needs-human': ['human-gated'],
      'no-issue': ['pr-check-exempt'],
      bot: ['pr-check-exempt'],
      dependencies: [],
      'autorelease-pending': [],
      'autorelease-tagged': [],
      'language-qualification': [],
    });
  });

  it('gives `no-issue` a colour no other declared label uses', () => {
    const colors = loadSchema().labels.map((label) => label.color);
    expect(colors.filter((color) => color === 'D4C5F9')).toHaveLength(1);
  });

  it('declares exactly the nine consumer-neutral roles in the JSON Schema', () => {
    const json = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'issue-schema.schema.json'), 'utf8')) as {
      definitions: { roles: { items: { enum: string[] } } };
    };
    expect(json.definitions.roles.items.enum).toEqual([...ROLES]);
  });
});

describe('a schema that breaks the vocabulary is refused, naming the path', () => {
  it.each<[string, Parameters<typeof schemaText>[0], RegExp]>([
    [
      'an undeclared property',
      (raw) => {
        (raw.fields[0] as Record<string, unknown>)['colour'] = 'red';
      },
      /^\/fields\/0 must NOT have additional properties \(`colour`\)$/,
    ],
    [
      'an unknown role',
      (raw) => {
        rawStatus(raw).options[1]!['roles'] = ['queued'];
      },
      /^\/fields\/0\/options\/1\/roles\/0 must be equal to one of the allowed values/,
    ],
    [
      'the retired role `leasable`',
      (raw) => {
        rawStatus(raw).options[1]!['roles'] = ['leasable'];
      },
      /^\/fields\/0\/options\/1\/roles\/0 must be equal to one of the allowed values/,
    ],
    [
      'the retired role `hands_off`',
      (raw) => {
        raw.labels[0]!['roles'] = ['hands_off'];
      },
      /^\/labels\/0\/roles\/0 must be equal to one of the allowed values/,
    ],
    [
      'an unknown writer',
      (raw) => {
        rawStatus(raw).options[0]!['written_by'] = ['robot'];
      },
      /^\/fields\/0\/options\/0\/written_by\/0 must match pattern/,
    ],
    [
      'the retired writer `hub`',
      (raw) => {
        raw.labels[1]!['applied_by'] = ['hub'];
      },
      /^\/labels\/1\/applied_by\/0 must match pattern/,
    ],
    [
      'an unknown location',
      (raw) => {
        raw.fields[1]!['location'] = 'repository_field';
      },
      /^\/fields\/1\/location must be equal to one of the allowed values \(allowed: project_field, issue_field\)$/,
    ],
    [
      'an unknown verify',
      (raw) => {
        raw.fields[1]!['verify'] = 'fuzzy';
      },
      /^\/fields\/1\/verify must be equal to one of the allowed values \(allowed: exact, exists\)$/,
    ],
    [
      'a key violating the pattern',
      (raw) => {
        rawStatus(raw).options[2]!['key'] = 'In_Progress';
      },
      /^\/fields\/0\/options\/2\/key must match pattern/,
    ],
    [
      'two options sharing a key',
      (raw) => {
        rawStatus(raw).options[3]!['key'] = 'ready';
      },
      /^\/fields\/0\/options has two entries sharing a key$/,
    ],
  ])('%s', (_name, mutate, expected) => {
    const found = problems(mutate);
    expect(found.some((problem) => expected.test(problem)), found.join('\n')).toBe(true);
  });

  it('reports every problem, not only the first', () => {
    const found = problems((raw) => {
      rawStatus(raw).options[0]!['roles'] = ['leasable'];
      raw.labels[0]!['applied_by'] = ['hub'];
    });
    expect(found.filter((problem) => /roles\/0|applied_by\/0/.test(problem))).toHaveLength(2);
  });

  it('refuses a pinned_to naming no declared issue type', () => {
    expect(
      problems((raw) => {
        raw.fields[1]!['pinned_to'] = ['epic'];
      }),
    ).toContain('/fields/1/pinned_to names `epic`, which is not a declared issue type key');
  });

  it('refuses a schema that drops a key the code reads', () => {
    expect(
      problems((raw) => {
        raw.labels[0]!['key'] = 'untriaged';
      }),
    ).toContain("/labels declares no label keyed `needs-triage`, which this package's code reads");
  });

  it('refuses a schema whose Status no longer singles out the state a verb seeds, accepts or writes', () => {
    expect(
      problems((raw) => {
        rawStatus(raw).options[2]!['roles'] = ['startable'];
      }),
    ).toContain('/fields Status: the role `startable` must pick exactly one option, and picks 2');
    expect(
      problems((raw) => {
        rawStatus(raw).options[4]!['written_by'] = ['hand'];
      }),
    ).toContain('/fields Status: written_by `park` must pick exactly one option, and picks 0');
    expect(
      problems((raw) => {
        rawStatus(raw).options[0]!['roles'] = [];
      }),
    ).toContain('/fields Status: the role `entry-state` must pick exactly one option, and picks 0');
    expect(
      problems((raw) => {
        rawStatus(raw).options[3]!['key'] = 'held';
      }),
    ).toContain('/fields Status: the key `blocked` must pick exactly one option, and picks 0');
  });

  it('refuses a schema with the ordering role on no field, or on a field without options', () => {
    expect(
      problems((raw) => {
        raw.fields[1]!['roles'] = ['grooming'];
      }),
    ).toContain('/fields: the role `ordering` must sit on exactly one single-select field, and sits on 0');
    expect(
      problems((raw) => {
        raw.fields[3]!['roles'] = ['grooming-gate', 'ordering'];
      }),
    ).toContain('/fields: the role `ordering` must sit on exactly one single-select field, and sits on 2');
  });

  it('refuses a schema dropping the default issue type capture files', () => {
    expect(
      problems((raw) => {
        raw.issue_types[0]!['key'] = 'chore';
      }),
    ).toContain("/issue_types declares no issue type keyed `task`, which this package's code reads");
  });

  it('refuses text that is not YAML, and a path that cannot be read', () => {
    expect(() => parseSchema({ text: 'fields: [', source: 'fixture' })).toThrow(/does not parse as YAML/);
    expect(() => loadSchema({ path: '/nonexistent/issue-schema.yaml' })).toThrow(/could not be read/);
  });
});

describe('the YAML resolves from a packed-tarball layout', () => {
  let sandbox: string | null = null;
  afterEach(() => {
    if (sandbox !== null) rmSync(sandbox, { recursive: true, force: true });
    sandbox = null;
  });

  it('finds issue-schema.yaml beside dist/ in an installed copy, not in the source tree', async () => {
    const manifest = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { files: string[] };
    expect(manifest.files).toEqual(expect.arrayContaining(['dist', 'issue-schema.yaml', 'issue-schema.schema.json']));

    // Exactly what `files` publishes, under node_modules, with its dependencies resolvable.
    sandbox = realpathSync(mkdtempSync(path.join(tmpdir(), 'gco-issues-pack-')));
    const installed = path.join(sandbox, 'node_modules', '@galanov-and-co', 'issues');
    for (const entry of manifest.files) {
      cpSync(path.join(PACKAGE_ROOT, entry), path.join(installed, entry), { recursive: true });
    }
    writeFileSync(path.join(installed, 'package.json'), readFileSync(path.join(PACKAGE_ROOT, 'package.json')));
    symlinkSync(path.join(PACKAGE_ROOT, 'node_modules'), path.join(installed, 'node_modules'), 'dir');

    const loader = (await import(pathToFileURL(path.join(installed, 'dist', 'schema', 'load.js')).href)) as typeof Load;
    expect(loader.SCHEMA_PATH).toBe(path.join(installed, 'issue-schema.yaml'));
    expect(loader.SCHEMA_PATH).not.toBe(SCHEMA_PATH);
    expect(loader.loadSchema().fields.map((field) => field.key)).toContain('status');
  });
});
