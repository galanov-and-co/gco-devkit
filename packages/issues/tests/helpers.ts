// The shared fixtures and the `gh` double every verb test drives.
//
// `gh` is injected throughout — nothing here spawns a process or reaches the network, so the
// suite runs with the wifi off and in CI without credentials. The double reads what the
// verb actually sent: the GraphQL document out of `-f query=…` and every `-f name=value`
// variable beside it, and answers by what the document asks for. A request shape it does not
// recognise resolves non-zero with `unstubbed:` in stderr, so a verb that starts sending
// something new fails loudly rather than silently taking a different path.

import { readdirSync } from 'node:fs';
import path from 'node:path';

import type { FieldValueNode, IssueFieldValueNode, ItemNode } from '../src/board.js';
import { poolOf, type Pool } from '../src/budgets.js';
import { main } from '../src/cli.js';
import type { ExitCode, GhResult, GhRunner } from '../src/gh.js';
import type { IssueSchema } from '../src/schema/types.js';

export const OWNER = 'galanov-and-co';
export const PROJECT_ID = 'PVT_project6';
export const TRIAGE_LABEL_ID = 'LA_needs_triage';
export const ESCALATION_LABEL_ID = 'LA_needs_human';
export const HUMAN_LABEL_ID = 'LA_from_human';
export const AGENT_LABEL_ID = 'LA_from_agent';
export const TODAY = '2026-08-14';

/** The node id the double gives each declared label, by name. */
const LABEL_IDS: Record<string, string> = {
  'needs-triage': TRIAGE_LABEL_ID,
  'needs-human': ESCALATION_LABEL_ID,
  'from-human': HUMAN_LABEL_ID,
  'from-agent': AGENT_LABEL_ID,
};

/**
 * The project's fields, carrying the trap the original gate hit: a second field ALSO named
 * `Priority` — the organisation issue field's project-side projection, which reports
 * `options: []`.
 */
export const PROJECT_FIELDS = [
  {
    __typename: 'ProjectV2SingleSelectField',
    id: 'PVTSSF_status',
    name: 'Status',
    dataType: 'SINGLE_SELECT',
    options: [
      { id: 'opt_inbox', name: 'Inbox' },
      { id: 'opt_ready', name: 'Ready' },
      { id: 'opt_progress', name: 'In Progress' },
      { id: 'opt_blocked', name: 'Blocked' },
      { id: 'opt_watch', name: 'Watch' },
      { id: 'opt_done', name: 'Done' },
    ],
  },
  { __typename: 'ProjectV2SingleSelectField', id: 'IFSS_priority', name: 'Priority', dataType: 'SINGLE_SELECT', options: [] },
  {
    __typename: 'ProjectV2SingleSelectField',
    id: 'PVTSSF_priority',
    name: 'Priority',
    dataType: 'SINGLE_SELECT',
    options: [
      { id: 'opt_p0', name: 'P0' },
      { id: 'opt_p1', name: 'P1' },
      { id: 'opt_p2', name: 'P2' },
      { id: 'opt_p3', name: 'P3' },
    ],
  },
  {
    __typename: 'ProjectV2SingleSelectField',
    id: 'PVTSSF_effort',
    name: 'Effort',
    dataType: 'SINGLE_SELECT',
    options: [
      { id: 'opt_xs', name: 'XS' },
      { id: 'opt_s', name: 'S' },
      { id: 'opt_m', name: 'M' },
      { id: 'opt_l', name: 'L' },
    ],
  },
  { __typename: 'ProjectV2Field', id: 'PVTF_groomed', name: 'Groomed', dataType: 'DATE' },
];

/**
 * The organization's issue fields, carrying the three the grooming verbs write — and carrying
 * them BESIDE the project's identically named fields above, which is the live shape of the
 * migration window: only the list a resolution reads decides which surface a write lands on.
 *
 * `Start date` and `Target date` are gone from here because they are gone from the store:
 * GitHub's two default organization issue fields were deleted, and their declarations
 * dropped with them. A fixture that still listed them would put an
 * `undeclared_issue_field` finding into every diff that is supposed to be clean.
 */
export const ISSUE_FIELDS = [
  {
    __typename: 'IssueFieldSingleSelect',
    id: 'IFSS_priority_org',
    name: 'Priority',
    dataType: 'SINGLE_SELECT',
    options: [
      { id: 'ifo_p0', name: 'P0' },
      { id: 'ifo_p1', name: 'P1' },
      { id: 'ifo_p2', name: 'P2' },
      { id: 'ifo_p3', name: 'P3' },
    ],
  },
  {
    __typename: 'IssueFieldSingleSelect',
    id: 'IFSS_effort_org',
    name: 'Effort',
    dataType: 'SINGLE_SELECT',
    options: [
      { id: 'ifo_xs', name: 'XS' },
      { id: 'ifo_s', name: 'S' },
      { id: 'ifo_m', name: 'M' },
      { id: 'ifo_l', name: 'L' },
    ],
  },
  { __typename: 'IssueFieldDate', id: 'IFD_groomed', name: 'Groomed', dataType: 'DATE' },
];

/** What the resolver selection returns under its alias. */
export const RESOLVER_REPLY = {
  projectV2: { id: PROJECT_ID, fields: { nodes: PROJECT_FIELDS } },
  issueFields: { nodes: ISSUE_FIELDS },
  issueTypes: {
    nodes: [
      { id: 'IT_task', name: 'Task' },
      { id: 'IT_bug', name: 'Bug' },
      { id: 'IT_feature', name: 'Feature' },
    ],
  },
};

const DATE_FIELDS = ['Groomed'];
const TEXT_FIELDS = ['Title'];
const CANONICAL_FIELDS = ['Status', 'Priority', 'Effort', 'Groomed', 'Title'];

/**
 * The fields that live on the ISSUE, and so arrive through the issue's own `issueFieldValues`
 * rather than the board item's `fieldValues`. A node fixture still names them all in one
 * `fields: {…}` map; this is where they are split onto the two surfaces.
 */
const ISSUE_FIELD_NAMES = ['Priority', 'Effort', 'Groomed'];

type Fields = Record<string, string | undefined>;

function canonicalFields(fields: Fields): Fields {
  const canonical: Fields = {};
  for (const [name, value] of Object.entries(fields)) {
    canonical[CANONICAL_FIELDS.find((known) => known.toLowerCase() === name.toLowerCase()) ?? name] = value;
  }
  return canonical;
}

/**
 * Field values as the `fieldValues` connection returns them: keyed on `field.name`, with an
 * unset field ABSENT rather than empty.
 */
function fieldValueNodes(fields: Fields, updatedAt: Record<string, string>): NonNullable<ItemNode['fieldValues']>['nodes'] {
  return Object.entries(fields).flatMap(([name, value]): FieldValueNode[] => {
    if (value === undefined) return [];
    if (DATE_FIELDS.includes(name)) {
      return [{ __typename: 'ProjectV2ItemFieldDateValue', date: value, field: { name } }];
    }
    if (TEXT_FIELDS.includes(name)) {
      return [{ __typename: 'ProjectV2ItemFieldTextValue', text: value, field: { name } }];
    }
    return [
      {
        __typename: 'ProjectV2ItemFieldSingleSelectValue',
        name: value,
        field: { name },
        ...(updatedAt[name] === undefined ? {} : { updatedAt: updatedAt[name] }),
      },
    ];
  });
}

export interface NodeOverrides {
  id?: string;
  isArchived?: boolean;
  projectNumber?: number;
  fields?: Fields;
  /** Each single-select's `updatedAt`, by field name. */
  updatedAt?: Record<string, string>;
  content?: Partial<NonNullable<ItemNode['content']>> | null;
}

/** The `issueFieldValues` connection for the fields that live on the organization. */
export function issueFieldValueNodes(fields: Fields): { nodes: IssueFieldValueNode[] } {
  return {
    nodes: Object.entries(fields).flatMap(([name, value]): IssueFieldValueNode[] => {
      if (value === undefined || !ISSUE_FIELD_NAMES.includes(name)) return [];
      return DATE_FIELDS.includes(name)
        ? [{ __typename: 'IssueFieldDateValue', value, field: { name } }]
        : [{ __typename: 'IssueFieldSingleSelectValue', name: value, field: { name } }];
    }),
  };
}

/** One GraphQL `ProjectV2Item` node. Defaults to `gco-portfolio#3` at `Status=Inbox`. */
export function makeNode(overrides: NodeOverrides = {}): ItemNode {
  const { fields = {}, content = {}, updatedAt = {} } = overrides;
  const all = { Status: 'Inbox', ...canonicalFields(fields) };
  const onProject = Object.fromEntries(Object.entries(all).filter(([name]) => !ISSUE_FIELD_NAMES.includes(name)));
  return {
    id: overrides.id ?? 'PVTI_item3',
    isArchived: overrides.isArchived ?? false,
    project: { number: overrides.projectNumber ?? 6 },
    content:
      content === null
        ? null
        : {
            __typename: 'Issue',
            number: 3,
            title: 'The bootstrap never fetches',
            url: 'https://github.com/galanov-and-co/gco-portfolio/issues/3',
            repository: { nameWithOwner: 'galanov-and-co/gco-portfolio' },
            ...content,
            issueFieldValues: issueFieldValueNodes(all),
          },
    fieldValues: { nodes: fieldValueNodes(onProject, updatedAt) },
  };
}

/** `repo#N` on the portfolio repository, as a board node. */
export function issueNode(
  repo: string,
  number: number,
  overrides: Omit<NodeOverrides, 'content'> & { title?: string } = {},
): ItemNode {
  return makeNode({
    id: `PVTI_${repo}_${number}`,
    ...overrides,
    content: {
      number,
      title: overrides.title ?? `${repo} issue ${number}`,
      url: `https://github.com/${OWNER}/${repo}/issues/${number}`,
      repository: { nameWithOwner: `${OWNER}/${repo}` },
    },
  });
}

/** The two-item board the verbs mostly run against: `gco-portfolio#3` and `gco-devkit#7`. */
export const BOARD_NODES: ItemNode[] = [
  makeNode(),
  makeNode({
    id: 'PVTI_item7',
    fields: { Status: 'Ready', Priority: 'P1' },
    content: {
      number: 7,
      title: 'Secrets scan passes while scanning nothing',
      url: 'https://github.com/galanov-and-co/gco-devkit/issues/7',
      repository: { nameWithOwner: 'galanov-and-co/gco-devkit' },
    },
  }),
];

/** The node id the double gives an issue. */
export function issueId(repo: string, number: number): string {
  return `I_${repo}_${number}`;
}

/** One recorded `gh` invocation, decoded. */
export interface Call {
  args: string[];
  query: string;
  variables: Record<string, string>;
  pool: Pool;
}

export function decode(args: readonly string[]): Call {
  const fields: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '-f') fields.push(args[index + 1] ?? '');
  }
  const variables: Record<string, string> = {};
  let query = '';
  for (const field of fields) {
    const equals = field.indexOf('=');
    const name = field.slice(0, equals);
    const value = field.slice(equals + 1);
    if (name === 'query') query = value;
    else variables[name] = value;
  }
  return { args: [...args], query, variables, pool: poolOf(args) };
}

export interface Board {
  /** The board's items; the item query and the scan answer from these. */
  nodes?: ItemNode[];
  /** The `projectItems` the item query returns, whatever issue it names; or a whole reply. */
  item?: ItemNode[] | ((call: Call) => Partial<GhResult>);
  /** The scan's items, one page; or a whole reply. */
  scan?: ItemNode[] | ((call: Call) => Partial<GhResult>);
  /** Rationale comment bodies by issue number; `null` is an alias the API could not resolve. */
  comments?: Record<string, string[] | null>;
  pullRequest?: { number: number } | null;
  /** The child's current parent, in a `link` reply. */
  childParent?: { number: number; repository: { nameWithOwner: string } } | null;
  childIssue?: null;
  parentIssue?: null;
  /** What `addSubIssue` returns; `null` refuses it. */
  subIssue?: unknown;
  /** The dedupe search's candidates. */
  search?: { number: number; title: string; url: string }[];
  /** The band print's occupants; defaults to the board's items carrying that band. */
  band?: ItemNode[];
  /** The capture lookup's repository; `null` for one that does not resolve. */
  repository?: { id?: string } | null;
  /** Whether a repository carries the `needs-triage` label. Default true. */
  triageLabel?: boolean;
  /** Label names the repository does NOT carry: `label(name:)` answers null for each. */
  missingLabels?: readonly string[];
  /**
   * The issues that are CLOSED, as `repo#N`; every other issue is OPEN. Answered only when
   * the document selects the issue's `state`, as GitHub does.
   */
  closedIssues?: readonly string[];
  /** The label names the located ISSUE carries. Default: none. */
  issueLabels?: readonly string[];
  /** The resolver's reply; `null` for a project this token cannot read. */
  resolver?: unknown;
  /** `rateLimit.remaining` on every query. */
  remaining?: number;
  /** `addProjectV2ItemById`'s item id; `null` for a reply with no item. */
  addedItemId?: string | null;
  /**
   * Refuse a field write. The reply is GitHub's real shape for a refused mutation: exit 1,
   * the refused alias nulled inside `data`, an `errors` entry naming it, and `gh`'s own
   * stderr line — see `refusedReply`.
   */
  refuseWrite?: (write: FieldWriteCall) => boolean;
  /** Refuse every call to these mutations, in the same realistic shape. */
  refuseMutation?: readonly string[];
  /** Answer any call before the double does; `undefined` falls through. */
  fail?: (call: Call) => Partial<GhResult> | undefined;
}

/** An issue's `state`, only when the document selects it. */
function stateOf({ board, query, repo, number }: { board: Board; query: string; repo: string; number: number }): { state?: string } {
  if (!/\bstate\b/.test(query)) return {};
  return { state: (board.closedIssues ?? []).includes(`${repo}#${number}`) ? 'CLOSED' : 'OPEN' };
}

function reply(data: unknown, code = 0): Partial<GhResult> {
  return { code, stdout: JSON.stringify({ data }) };
}

/** The message the double's GitHub gives for a refused write, naming what it refused. */
export function refusalMessage(subject: string): string {
  return `Resource not accessible by personal access token (${subject})`;
}

/**
 * A refused mutation as `gh api graphql` really returns it (captured live, 2026-09-15): exit
 * 1, stdout carrying `data` with the refused field NULL beside an `errors` array whose `path`
 * names it, and `gh: <message>` on stderr. A write that fails this way still parses as data,
 * which is exactly why a verb must read `errors` rather than trust that data came back.
 */
export function refusedReply(
  data: Record<string, unknown>,
  refused: readonly { path: string; message: string }[],
): Partial<GhResult> {
  return {
    code: 1,
    stdout: JSON.stringify({
      data,
      errors: refused.map(({ path: field, message }) => ({
        type: 'FORBIDDEN',
        path: [field],
        locations: [{ line: 1, column: 12 }],
        message,
      })),
    }),
    stderr: refused.map(({ message }) => `gh: ${message}`).join('\n'),
  };
}

const REPOSITORY_PATTERN = /repository\(owner: "([\w.-]+)", name: "([\w.-]+)"\) \{ (?:l\d+: label\(name: "[^"]*"\) \{ id \} )*issue\(number: (\d+)\)/;

/** The aliased label lookups one item query carries, in the order it asked for them. */
const LABEL_LOOKUP_PATTERN = /(l\d+): label\(name: "([^"]*)"\) \{ id \}/g;

/** Does the repository carry this label? `triageLabel: false` is the older spelling of one entry. */
function repositoryCarries(board: Board, name: string): boolean {
  if (name === 'needs-triage' && board.triageLabel === false) return false;
  return !(board.missingLabels ?? []).includes(name);
}

/** The answer to every aliased label lookup one document carries. */
function labelLookups(board: Board, query: string): Record<string, { id: string } | null> {
  return Object.fromEntries(
    [...query.matchAll(LABEL_LOOKUP_PATTERN)].map(([, alias = '', name = '']) => [
      alias,
      repositoryCarries(board, name) ? { id: LABEL_IDS[name] ?? `LA_${name}` } : null,
    ]),
  );
}

function matchingNodes({ query, nodes }: { query: string; nodes: readonly ItemNode[] }): ItemNode[] {
  const matched = REPOSITORY_PATTERN.exec(query);
  const nameWithOwner = `${matched?.[1]}/${matched?.[2]}`;
  const number = Number(matched?.[3]);
  return nodes.filter(
    (node) => node.content?.number === number && node.content.repository?.nameWithOwner === nameWithOwner,
  );
}

export interface FieldWriteCall {
  alias: string | null;
  /** The subject the write addressed: a project item id, or an ISSUE id on the issue surface. */
  itemId: string;
  fieldId: string;
  optionId: string | null;
  date: string | null;
  /** Which store the write landed in. */
  surface: 'project' | 'issue';
}

const FIELD_WRITE_PATTERN =
  /(?:(o\d+): )?updateProjectV2ItemFieldValue\(input: \{ projectId: "[^"]*", itemId: "([^"]*)", fieldId: "([^"]*)", value: \{ (?:singleSelectOptionId: "([^"]*)"|date: "([^"]*)") \} \}\)/g;

const ISSUE_FIELD_WRITE_PATTERN =
  /(?:(o\d+): )?setIssueFieldValue\(input: \{ issueId: "([^"]*)", issueFields: \[\{ fieldId: "([^"]*)", (?:singleSelectOptionId: "([^"]*)"|dateValue: "([^"]*)") \}\] \}\)/g;

/** Every field write one document carries, on either surface, in document order. */
export function fieldWritesIn(query: string): FieldWriteCall[] {
  const read = (pattern: RegExp, surface: 'project' | 'issue'): { at: number; write: FieldWriteCall }[] =>
    [...query.matchAll(pattern)].map((match) => {
      const [, alias, itemId, fieldId, optionId, date] = match;
      return {
        at: match.index ?? 0,
        write: {
          alias: alias ?? null,
          itemId: itemId ?? '',
          fieldId: fieldId ?? '',
          optionId: optionId ?? null,
          date: date ?? null,
          surface,
        },
      };
    });
  return [...read(FIELD_WRITE_PATTERN, 'project'), ...read(ISSUE_FIELD_WRITE_PATTERN, 'issue')]
    .sort((a, b) => a.at - b.at)
    .map(({ write }) => write);
}

/** Every field write a run sent, on either surface, in order. */
export function fieldWrites(calls: readonly Call[]): FieldWriteCall[] {
  return calls.flatMap((call) => fieldWritesIn(call.query));
}

/** The calls whose document invokes `name(`. */
export function callsTo(calls: readonly Call[], name: string): Call[] {
  return calls.filter((call) => call.query.includes(`${name}(`));
}

/** Every mutation a run sent. */
export function mutations(calls: readonly Call[]): Call[] {
  return calls.filter((call) => call.query.startsWith('mutation'));
}

const RATIONALE_ALIAS_PATTERN = /(o\d+): repository\(owner: "[\w.-]+", name: "[\w.-]+"\) \{ issue\(number: (\d+)\)/g;
/** What one search page holds, mirroring `SEARCH_PAGE_SIZE`; the cursor is the offset as text. */
const SEARCH_PAGE = 100;

const LINK_END_PATTERN = /(child|parent): repository\(owner: "([\w.-]+)", name: "([\w.-]+)"\) \{ issue\(number: (\d+)\)/g;

/** The double's answer to one decoded call. */
function answer(call: Call, board: Board): Partial<GhResult> {
  const { query } = call;
  const nodes = board.nodes ?? BOARD_NODES;
  const rateLimit = { cost: 1, remaining: board.remaining ?? 4_000 };
  const resolver = board.resolver === undefined ? RESOLVER_REPLY : board.resolver;
  const withResolver = (data: Record<string, unknown>): Record<string, unknown> =>
    query.includes('resolver: organization(') ? { ...data, resolver } : data;
  const queryReply = (data: Record<string, unknown>, code = 0): Partial<GhResult> =>
    reply({ ...withResolver(data), rateLimit }, code);

  if (query.startsWith('mutation')) {
    const refusedName = board.refuseMutation?.find((name) => query.includes(`${name}(`));
    if (refusedName !== undefined) {
      return refusedReply({ [refusedName]: null }, [{ path: refusedName, message: refusalMessage(refusedName) }]);
    }
    if (query.includes('updateProjectV2ItemFieldValue(') || query.includes('setIssueFieldValue(')) {
      const writes = fieldWritesIn(query);
      const data: Record<string, unknown> = {};
      const refused: { path: string; message: string }[] = [];
      for (const write of writes) {
        const root = write.surface === 'issue' ? 'setIssueFieldValue' : 'updateProjectV2ItemFieldValue';
        const key = write.alias ?? root;
        if (board.refuseWrite?.(write) === true) {
          data[key] = null;
          refused.push({ path: key, message: refusalMessage(write.itemId) });
        } else {
          data[key] = write.surface === 'issue' ? { clientMutationId: null } : { projectV2Item: { id: write.itemId } };
        }
      }
      return refused.length > 0 ? refusedReply(data, refused) : reply(data);
    }
    if (query.includes('addProjectV2ItemById(')) {
      const id = board.addedItemId === undefined ? 'PVTI_new' : board.addedItemId;
      return reply({ addProjectV2ItemById: id === null ? { item: null } : { item: { id } } });
    }
    if (query.includes('createIssue(')) {
      return reply({
        createIssue: { issue: { id: 'I_created42', number: 42, url: 'https://github.com/galanov-and-co/gco-portfolio/issues/42' } },
      });
    }
    if (query.includes('addComment(')) return reply({ addComment: { clientMutationId: null } });
    if (query.includes('addLabelsToLabelable(')) return reply({ addLabelsToLabelable: { clientMutationId: null } });
    if (query.includes('removeLabelsFromLabelable(')) return reply({ removeLabelsFromLabelable: { clientMutationId: null } });
    if (query.includes('closeIssue(')) return reply({ closeIssue: { issue: { number: 3 } } });
    if (query.includes('addSubIssue(')) {
      const subIssue = board.subIssue === undefined ? { issue: { number: 81 } } : board.subIssue;
      return subIssue === null
        ? refusedReply({ addSubIssue: null }, [{ path: 'addSubIssue', message: refusalMessage('addSubIssue') }])
        : reply({ addSubIssue: subIssue });
    }
    return { code: 1, stderr: `unstubbed mutation: ${query}` };
  }

  // The ISSUE_ADVANCED read — `query()`'s search plan and `set --priority`'s band print. It
  // is told apart from `capture`'s dedupe search by `issueCount`, which only this one selects.
  if (query.includes('search(') && query.includes('issueCount')) {
    const matched = /field\.([a-z0-9-]+):"([^"]*)"/.exec(call.variables['q'] ?? '');
    const field = CANONICAL_FIELDS.find((name) => name.toLowerCase() === (matched?.[1] ?? '').replace('-', ' '));
    const wanted = matched?.[2];
    const selected =
      board.band ??
      (field === undefined || wanted === undefined
        ? nodes
        : nodes.filter((node) =>
            (node.content?.issueFieldValues?.nodes ?? []).some(
              (value) => value?.field?.name === field && (value.name ?? value.value) === wanted,
            ),
          ));
    // A search answers 100 at a time, and the caller follows the cursor — so the double pages
    // too: a band larger than one page costs more than one request, which is what the
    // `searchPages` budget dimension is sized against.
    const start = Number(call.variables['after'] ?? 0);
    const page = selected.slice(start, start + SEARCH_PAGE);
    const next = start + SEARCH_PAGE < selected.length ? String(start + SEARCH_PAGE) : null;
    return queryReply({
      search: {
        issueCount: selected.length,
        pageInfo: { hasNextPage: next !== null, endCursor: next },
        nodes: page.map((node) => ({
          __typename: 'Issue',
          number: node.content?.number,
          title: node.content?.title,
          url: node.content?.url,
          repository: node.content?.repository,
          issueFieldValues: node.content?.issueFieldValues ?? { nodes: [] },
        })),
      },
    });
  }
  if (query.includes('search(')) {
    return queryReply({ search: { nodes: board.search ?? [] } });
  }
  if (query.includes('child: repository(')) {
    const ends: Record<string, unknown> = {};
    for (const [, role = '', owner, repo, number] of query.matchAll(LINK_END_PATTERN)) {
      const numeric = Number(number);
      const projectItems = {
        nodes: nodes.filter(
          (node) => node.content?.number === numeric && node.content.repository?.nameWithOwner === `${owner}/${repo}`,
        ),
      };
      const override = role === 'child' ? board.childIssue : board.parentIssue;
      ends[role] = {
        issue:
          override === null
            ? null
            : {
                id: issueId(String(repo), numeric),
                number: numeric,
                ...stateOf({ board, query, repo: String(repo), number: numeric }),
                ...(role === 'child' ? { parent: board.childParent ?? null } : {}),
                projectItems,
              },
      };
    }
    return queryReply(ends);
  }
  if (query.includes('projectItems(')) {
    if (typeof board.item === 'function') return board.item(call);
    const matched = REPOSITORY_PATTERN.exec(query);
    const found = Array.isArray(board.item) ? board.item : matchingNodes({ query, nodes });
    // One aliased `label(name:)` per label the caller named, answered by NAME — so a query
    // that asks for two gets two ids rather than one reused under both aliases.
    const lookups = labelLookups(board, query);
    // Returned ONLY when the document selects it, exactly as GitHub does: a verb that stops
    // asking for the issue's labels must not keep reading them off the double.
    const carried = query.includes('labels(first:')
      ? { labels: { nodes: (board.issueLabels ?? []).map((name) => ({ name })) } }
      : {};
    return queryReply({
      repository: {
        ...lookups,
        issue: {
          id: issueId(String(matched?.[2]), Number(matched?.[3])),
          ...carried,
          ...stateOf({ board, query, repo: String(matched?.[2]), number: Number(matched?.[3]) }),
          projectItems: { nodes: found },
        },
      },
    });
  }
  if (query.includes('pullRequest(')) {
    const pullRequest = board.pullRequest ?? null;
    return queryReply({ repository: { pullRequest } }, pullRequest === null ? 1 : 0);
  }
  if (query.includes('comments(last:')) {
    const data: Record<string, unknown> = {};
    let partial = false;
    for (const [, alias = '', number = ''] of query.matchAll(RATIONALE_ALIAS_PATTERN)) {
      const bodies = board.comments?.[number];
      if (bodies === null) {
        data[alias] = { issue: null };
        partial = true;
        continue;
      }
      data[alias] = { issue: { comments: { nodes: (bodies ?? []).map((body) => ({ body })) } } };
    }
    // A partial reply exits NON-ZERO while carrying usable data — verified against the live API.
    return queryReply(data, partial ? 1 : 0);
  }
  if (query.includes('items(first:')) {
    if (typeof board.scan === 'function') return board.scan(call);
    return queryReply({
      organization: {
        projectV2: { items: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: board.scan ?? nodes } },
      },
    });
  }
  if (query.includes('{ id l0: label(name:')) {
    const repository = board.repository === undefined ? { id: 'R_portfolio', ...labelLookups(board, query) } : board.repository;
    return queryReply({ repository });
  }
  const idOnly = /repository\(owner: "[\w.-]+", name: "([\w.-]+)"\) \{ issue\(number: (\d+)\) \{ id \} \}/.exec(query);
  if (idOnly !== null) {
    return queryReply({ repository: { issue: { id: issueId(String(idOnly[1]), Number(idOnly[2])) } } });
  }
  if (query.includes('resolver: organization(')) return queryReply({});
  return { code: 1, stderr: `unstubbed: ${query}` };
}

/**
 * Connections GitHub returns ONLY when the document selects them, and the text that selects
 * each one. The fixtures build whole nodes, so without this the double answers with data the
 * request never asked for — and a selection deleted from the production query keeps working
 * against the double while failing against GitHub. That is not a hypothetical: dropping the
 * `issueFieldValues` selection from the scan, the item query and `query()`'s search left the
 * suite 506/506 green, hiding `ready --all` promoting nothing.
 */
const SELECTION_GATED = [['issueFieldValues', 'issueFieldValues(']] as const;

/** Strip from a reply every gated connection the document did not select. */
function honourSelection(query: string, stdout: string): string {
  const drop = SELECTION_GATED.filter(([, selects]) => !query.includes(selects)).map(([key]) => key);
  if (drop.length === 0 || stdout.length === 0) return stdout;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return stdout;
  }
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    for (const key of drop) delete record[key];
    for (const value of Object.values(record)) walk(value);
  };
  walk(parsed);
  return JSON.stringify(parsed);
}

/** A `gh` double over a board, recording every call it receives. */
export function makeGh(board: Board = {}): { gh: GhRunner; calls: Call[] } {
  const calls: Call[] = [];
  const gh: GhRunner = ({ args }) => {
    const call = decode(args);
    calls.push(call);
    const body = board.fail?.(call) ?? answer(call, board);
    const result = { code: 0, stdout: '', stderr: '', spawnError: null, ...body };
    return Promise.resolve({ ...result, stdout: honourSelection(call.query, result.stdout) });
  };
  return { gh, calls };
}

export interface Run {
  code: ExitCode;
  lines: string[];
  text: string;
  calls: Call[];
}

/** Run one command line through `main` against a board. */
export async function run(
  argv: readonly string[],
  board: Board = {},
  options: { cwd?: string; schema?: IssueSchema } = {},
): Promise<Run> {
  const { gh, calls } = makeGh(board);
  const lines: string[] = [];
  const code = await main({
    argv,
    gh,
    log: (line = '') => lines.push(String(line)),
    today: () => TODAY,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.schema === undefined ? {} : { schema: options.schema }),
  });
  return { code, lines, text: lines.join('\n'), calls };
}

/** An unauthenticated `gh`: every call exits 1 with nothing on stdout. */
export const UNAUTHENTICATED: Board = {
  fail: () => ({ code: 1, stdout: '', stderr: 'gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN' }),
};

/** A one-page scan reply. */
export function scanPage(nodes: readonly ItemNode[], next: string | null = null): Partial<GhResult> {
  return reply({
    organization: {
      projectV2: { items: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes } },
    },
    rateLimit: { cost: 1, remaining: 4_000 },
  });
}

/** Every file under `dir`, recursively. */
export function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** The `content { ... on Issue { … } }` body the run's first scan asked for. */
export function scanIssueSelection(calls: readonly Call[]): string {
  const scan = calls.find((call) => call.query.includes('items(first:'));
  return /\.\.\. on Issue \{ (.*?) \} \.\.\. on PullRequest/.exec(scan?.query ?? '')?.[1] ?? '';
}
