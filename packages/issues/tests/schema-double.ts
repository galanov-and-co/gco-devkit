// A `gh` double for the schema readers and `schema apply`: a live store built to match the
// shipped schema exactly, which a test then breaks by one object.

import { main } from '../src/cli.js';
import type { GhResult, GhRunner } from '../src/gh.js';
import type { ExitCode } from '../src/gh.js';
import { loadSchema } from '../src/schema/load.js';
import { BOT_CONFIG_FILES } from '../src/schema/read-live.js';
import { decode, refusedReply, type Call } from './helpers.js';

export interface StoreRepository {
  name: string;
  labels: string[];
  /** Bot configuration file text by alias: `dependabot`, `renovate`, `releasePlease`, … */
  files?: Record<string, string>;
}

/** One project item as the status-drift read sees it. */
export interface StoreItem {
  id: string;
  type: 'ISSUE' | 'PULL_REQUEST' | 'DRAFT_ISSUE' | 'REDACTED';
  isArchived?: boolean;
  repo?: string;
  /** The repository's owner; the organization when absent. */
  owner?: string;
  number?: number;
  state?: 'OPEN' | 'CLOSED';
  closedAt?: string | null;
  /** The Status option's name; `null` or absent for an item carrying none. */
  status?: string | null;
  /** The Status field value's `updatedAt`; omitted from the reply when absent. */
  statusUpdatedAt?: string;
  /** `content: null` — an issue item whose content the token cannot read. */
  unreadable?: boolean;
}

/** One `ProjectV2ItemStatusChangedEvent` on an issue's timeline, oldest first. */
export interface StoreEvent {
  createdAt: string;
  /** The Status name the event wrote; `''` for a cleared Status. */
  status: string;
  actor: string | null;
  project: number;
}

/**
 * The project's built-in workflows as the API listed them on 2026-09-23 (`totalCount` 7) — a
 * literal, not derived from the schema, so a clean store tests the shipped declaration.
 */
export const LIVE_WORKFLOWS: readonly { name: string; enabled: boolean }[] = [
  { name: 'Auto-add sub-issues to project', enabled: false },
  { name: 'Auto-close issue', enabled: true },
  { name: 'Item added to project', enabled: false },
  { name: 'Item closed', enabled: true },
  { name: 'Item reopened', enabled: true },
  { name: 'Pull request linked to issue', enabled: false },
  { name: 'Pull request merged', enabled: true },
];

export interface Store {
  projectFields: { __typename: string; id: string; name: string; dataType: string; options?: { id: string; name: string }[] }[];
  issueFields: {
    __typename: string;
    id: string;
    name: string;
    dataType: string;
    options?: { name: string; description?: string | null }[];
  }[];
  issueTypes: string[];
  repositories: StoreRepository[];
  workflows: { name: string; enabled: boolean }[];
  /** The project's items, in board order; the double pages them 100 at a time. */
  items: StoreItem[];
  /** Every items page says it has a next one, as a cursor that never ends. */
  endlessItems?: boolean;
  /**
   * Status events by `<repo>#<number>` (`<owner>/<repo>#<number>` outside the organization); an issue absent here has none on its timeline, and
   * `null` answers its alias with no issue, as a history the token cannot read.
   */
  events: Record<string, StoreEvent[] | null>;
  /** Bot configuration files GitHub refuses, as `<repository>/<alias>`: `null` in the data, an error beside it. */
  refuseFiles?: string[];
  /** The `type` of the error GitHub gives for every preset, each answered `null`. */
  refusePresets?: string;
  /** Preset files by `owner/repo/path`. */
  presets: Record<string, string>;
  /**
   * Override a totalCount to simulate a truncated listing; `null` omits the totalCount. `labels`
   * is by repository name.
   */
  totals?: {
    repositories?: number | null;
    issueFields?: number | null;
    issueTypes?: number | null;
    projectFields?: number | null;
    labels?: Record<string, number | null>;
    workflows?: number | null;
    items?: number | null;
  };
  /** Aliases of creation mutations GitHub refuses. */
  refuseCreate?: (call: string) => boolean;
  /**
   * The payload GitHub answers an accepted creation with, in place of the created object — `undefined`
   * keeps the default. `{ clientMutationId: null }` is the 2026-09-16 answer that created nothing.
   */
  createdAs?: (call: string) => unknown;
  /** An error GitHub reports against an accepted creation's alias, beside its non-null payload. */
  createError?: (call: string) => string | undefined;
  /**
   * Refuse any request selecting the project's `workflows` with this message, in GitHub's own
   * shape (run 36104789964, an App token holding Projects: read): `ProjectV2.workflows` is
   * NON_NULL, so the refusal nulls the WHOLE `projectV2` node — its `fields` too, when the same
   * request selected them.
   */
  refuseWorkflows?: string;
  /** Answer any call first; `undefined` falls through. */
  fail?: (call: Call) => Partial<GhResult> | undefined;
}

/** GitHub's message for a file the token may not read. */
export const REFUSED = 'Resource not accessible by integration';

const SYSTEM_FIELDS = [
  ['Title', 'TITLE'],
  ['Assignees', 'ASSIGNEES'],
  ['Labels', 'LABELS'],
  ['Repository', 'REPOSITORY'],
  ['Parent issue', 'PARENT_ISSUE'],
] as const;

export const PORTFOLIO = ['gco-portfolio', 'gco-wiki', 'gco-devkit'];

/** A store that matches the shipped schema on every surface. */
export function cleanStore(): Store {
  const schema = loadSchema();
  const typename = (type: string): string =>
    ({ single_select: 'SingleSelect', date: 'Date', text: 'Text', number: 'Number' })[type] ?? 'Date';
  return {
    projectFields: [
      ...SYSTEM_FIELDS.map(([name, dataType]) => ({ __typename: 'ProjectV2Field', id: `PVTF_${name}`, name, dataType })),
      ...schema.fields
        .filter((field) => field.location === 'project_field')
        .map((field) => ({
          __typename: field.type === 'single_select' ? 'ProjectV2SingleSelectField' : 'ProjectV2Field',
          id: `PVTF_${field.key}`,
          name: field.name,
          dataType: field.type.toUpperCase(),
          ...(field.options === undefined ? {} : { options: field.options.map((option) => ({ id: `opt_${option.key}`, name: option.name })) }),
        })),
    ],
    issueFields: schema.fields
      .filter((field) => field.location === 'issue_field')
      .map((field) => ({
        __typename: `IssueField${typename(field.type)}`,
        id: `IF_${field.key}`,
        name: field.name,
        dataType: field.type.toUpperCase(),
        ...(field.options === undefined
          ? {}
          : {
              options: field.options.map((option) => ({
                name: option.name,
                ...(option.description === undefined ? {} : { description: option.description }),
              })),
            }),
      })),
    issueTypes: schema.issueTypes.map((type) => type.name),
    repositories: PORTFOLIO.map((name) => ({ name, labels: schema.labels.map((label) => label.name) })),
    workflows: LIVE_WORKFLOWS.map((workflow) => ({ ...workflow })),
    items: [
      { id: 'PVTI_open', type: 'ISSUE', repo: 'gco-portfolio', number: 1, state: 'OPEN', closedAt: null, status: 'Ready' },
      { id: 'PVTI_closed', type: 'ISSUE', repo: 'gco-wiki', number: 2, state: 'CLOSED', closedAt: '2026-09-01T10:00:00Z', status: 'Done' },
    ],
    events: {},
    presets: {},
  };
}

function reply(data: unknown, code = 0): Partial<GhResult> {
  return { code, stdout: JSON.stringify({ data: { ...(data as object), rateLimit: { cost: 1, remaining: 4_000 } } }) };
}

/** A connection's `totalCount`: the override when one is given, omitted when it is `null`. */
function totalCount(override: number | null | undefined, length: number): { totalCount?: number } {
  if (override === null) return {};
  return { totalCount: override ?? length };
}

const ALIAS_CALL = /(o\d+): (createLabel|createIssueField)\(/g;
const HISTORY_ALIAS = /(i\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ issue\(number: (\d+)\)/g;

const CREATED_FIELD_TYPES: Record<string, string> = {
  DATE: 'IssueFieldDate',
  TEXT: 'IssueFieldText',
  NUMBER: 'IssueFieldNumber',
  SINGLE_SELECT: 'IssueFieldSingleSelect',
};

/**
 * GitHub's payload for an accepted creation: the created object, named as the input named it — but
 * only what the call selects, so a dropped selection or a missing union fragment reads back empty.
 */
function createdPayload(mutation: string, segment: string): unknown {
  const name = /name: "([^"]+)"/.exec(segment)?.[1] ?? '';
  if (mutation === 'createLabel') return segment.includes('{ label { id name } }') ? { label: { id: `LA_${name}`, name } } : {};
  if (!segment.includes('{ issueField {')) return {};
  const type = CREATED_FIELD_TYPES[/dataType: (\w+)/.exec(segment)?.[1] ?? ''] ?? '';
  return { issueField: segment.includes(`... on ${type} { id name }`) ? { id: `IF_${name}`, name } : {} };
}

function answer(call: Call, store: Store): Partial<GhResult> {
  const { query } = call;
  if (query.startsWith('mutation')) {
    const data: Record<string, unknown> = {};
    const refused: { path: string; message: string }[] = [];
    for (const [, alias = '', name = ''] of query.matchAll(ALIAS_CALL)) {
      const segment = query.slice(query.indexOf(`${alias}: ${name}(`)).split(/ o\d+: /)[0] ?? '';
      if (store.refuseCreate?.(segment) === true) {
        data[alias] = null;
        refused.push({ path: alias, message: `Name has already been taken (${alias})` });
      } else {
        data[alias] = store.createdAs?.(segment) ?? createdPayload(name, segment);
        const message = store.createError?.(segment);
        if (message !== undefined) refused.push({ path: alias, message });
      }
    }
    if (Object.keys(data).length === 0) return { code: 1, stderr: `unstubbed mutation: ${query}` };
    return refused.length > 0 ? refusedReply(data, refused) : { code: 0, stdout: JSON.stringify({ data }) };
  }
  if (query.includes('issueTypes(first:')) {
    return reply({
      organization: {
        id: 'O_org',
        issueFields: { ...totalCount(store.totals?.issueFields, store.issueFields.length), nodes: store.issueFields },
        issueTypes: { ...totalCount(store.totals?.issueTypes, store.issueTypes.length), nodes: store.issueTypes.map((name) => ({ name })) },
      },
    });
  }
  if (query.includes('items(first:')) {
    const after = /after: "(\d+)"/.exec(query)?.[1];
    const start = after === undefined ? 0 : Number(after);
    const page = store.items.slice(start, start + 100);
    const end = start + page.length;
    return reply({
      organization: {
        projectV2: {
          items: {
            ...totalCount(store.totals?.items, store.items.length),
            pageInfo:
              store.endlessItems === true
                ? { hasNextPage: true, endCursor: String(start + 100) }
                : { hasNextPage: end < store.items.length, endCursor: page.length === 0 ? null : String(end) },
            nodes: page.map((item) => ({
              id: item.id,
              isArchived: item.isArchived ?? false,
              type: item.type,
              content:
                item.unreadable === true || item.type === 'REDACTED'
                  ? null
                  : item.type === 'ISSUE'
                    ? {
                        __typename: 'Issue',
                        number: item.number,
                        state: item.state,
                        closedAt: item.closedAt ?? null,
                        repository: { nameWithOwner: `${item.owner ?? 'galanov-and-co'}/${item.repo}` },
                      }
                    : { __typename: item.type === 'PULL_REQUEST' ? 'PullRequest' : 'DraftIssue' },
              status:
                item.status === undefined || item.status === null
                  ? null
                  : {
                      name: item.status,
                      // Answered only when selected, so a query that stops asking is caught.
                      ...(item.statusUpdatedAt === undefined || !/ProjectV2ItemFieldSingleSelectValue \{[^}]*\bupdatedAt\b/.test(query)
                        ? {}
                        : { updatedAt: item.statusUpdatedAt }),
                    },
            })),
          },
        },
      },
    });
  }
  if (query.includes('timelineItems(')) {
    const data: Record<string, unknown> = {};
    for (const [, alias = '', owner = '', repo = '', number = ''] of query.matchAll(HISTORY_ALIAS)) {
      const events = store.events[owner === 'galanov-and-co' ? `${repo}#${number}` : `${owner}/${repo}#${number}`];
      data[alias] =
        events === null
          ? { issue: null }
          : {
              issue: {
                timelineItems: {
                  nodes: (events ?? []).map((event) => ({
                    createdAt: event.createdAt,
                    ...(/ProjectV2ItemStatusChangedEvent \{[^}]*\bstatus\b/.test(query) ? { status: event.status } : {}),
                    actor: event.actor === null ? null : { login: event.actor },
                    project: { number: event.project },
                  })),
                },
              },
            };
    }
    return reply(data);
  }
  if (query.includes('projectV2(number:')) {
    if (query.includes('workflows(first:') && store.refuseWorkflows !== undefined) {
      return {
        code: 1,
        stdout: JSON.stringify({
          data: { organization: { projectV2: null }, rateLimit: { cost: 1, remaining: 4_000 } },
          errors: [{ type: 'FORBIDDEN', path: ['organization', 'projectV2', 'workflows'], message: store.refuseWorkflows }],
        }),
        stderr: `gh: ${store.refuseWorkflows}`,
      };
    }
    // Each connection is answered only when selected, so a request that stops asking is caught.
    return reply({
      organization: {
        projectV2: {
          id: 'PVT_project',
          ...(query.includes('fields(first:')
            ? { fields: { ...totalCount(store.totals?.projectFields, store.projectFields.length), nodes: store.projectFields } }
            : {}),
          ...(query.includes('workflows(first:')
            ? { workflows: { ...totalCount(store.totals?.workflows, store.workflows.length), nodes: store.workflows } }
            : {}),
        },
      },
    });
  }
  if (query.includes('repositories(first:')) {
    const listing = reply({
      organization: {
        repositories: {
          ...totalCount(store.totals?.repositories, store.repositories.length),
          nodes: store.repositories.map((repository) => ({
            id: `R_${repository.name}`,
            name: repository.name,
            labels: {
              ...totalCount(store.totals?.labels?.[repository.name], repository.labels.length),
              nodes: repository.labels.map((name) => ({ name })),
            },
            ...Object.fromEntries(
              Object.keys(BOT_CONFIG_FILES).map((alias) => [
                alias,
                repository.files?.[alias] === undefined ? null : { text: repository.files[alias] },
              ]),
            ),
          })),
        },
      },
    });
    if (store.refuseFiles === undefined) return listing;
    const errors = store.refuseFiles.map((entry) => {
      const [name, alias = ''] = entry.split('/');
      const index = store.repositories.findIndex((repository) => repository.name === name);
      return { type: 'FORBIDDEN', path: ['organization', 'repositories', 'nodes', index, alias], message: REFUSED };
    });
    return { code: 1, stdout: JSON.stringify({ ...JSON.parse(String(listing.stdout)), errors }), stderr: `gh: ${REFUSED}` };
  }
  if (query.includes('p0: repository(')) {
    const data: Record<string, unknown> = {};
    for (const [, alias = '', owner, repo, file] of query.matchAll(
      /(p\d+): repository\(owner: "([^"]+)", name: "([^"]+)"\) \{ object\(expression: "HEAD:([^"]+)"\)/g,
    )) {
      const text = store.presets[`${owner}/${repo}/${file}`];
      data[alias] = store.refusePresets === undefined ? { object: text === undefined ? null : { text } } : null;
    }
    if (store.refusePresets === undefined) return reply(data);
    const errors = Object.keys(data).map((alias) => ({ type: store.refusePresets, path: [alias], message: REFUSED }));
    return { code: 1, stdout: JSON.stringify({ data, errors }), stderr: `gh: ${REFUSED}` };
  }
  return { code: 1, stderr: `unstubbed: ${query}` };
}

export function makeSchemaGh(store: Store): { gh: GhRunner; calls: Call[] } {
  const calls: Call[] = [];
  const gh: GhRunner = ({ args }) => {
    const call = decode(args);
    calls.push(call);
    return Promise.resolve({ code: 0, stdout: '', stderr: '', spawnError: null, ...(store.fail?.(call) ?? answer(call, store)) });
  };
  return { gh, calls };
}

export interface SchemaRun {
  code: ExitCode;
  text: string;
  lines: string[];
  calls: Call[];
}

/** Run `issues schema …` against a store. */
export async function runSchema(
  argv: readonly string[],
  store: Store,
  options: { cwd?: string } = {},
): Promise<SchemaRun> {
  const { gh, calls } = makeSchemaGh(store);
  const lines: string[] = [];
  const code = await main({
    argv,
    gh,
    log: (line = '') => lines.push(String(line)),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  });
  return { code, text: lines.join('\n'), lines, calls };
}
