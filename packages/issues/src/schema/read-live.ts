// The live readers `schema verify` and `schema apply` hand to `diffSchema`: one aliased
// GraphQL request per surface.
//
// | Request | Surface |
// |---|---|
// | organization | its node id, its issue fields and its issue types |
// | project fields | the project's fields and each single-select's options |
// | project workflows | its built-in workflows' on/off state |
// | repositories | every repository GitHub does not mark archived: its node id, its labels, and the bot configuration files that name labels |
// | presets | only when a Renovate config extends a `local>` preset: the preset files, one alias each |
//
// A LISTING THAT DID NOT COME BACK WHOLE IS NOT READ. Every connection is checked against its
// `totalCount`; a truncated one fails the read (exit 2) rather than reporting "missing" for
// whatever sat past the page — an absence from a partial listing is not an absence.
//
// THE PROJECT IS READ IN TWO REQUESTS (galanov-and-co/gco-devkit#577). `ProjectV2.workflows` is
// NON_NULL, so when GitHub refuses it — as it does an App token holding Projects: read — the
// refusal nulls the whole `projectV2` node, and in one request with the fields it took them
// too, reporting a workflows refusal as an unreadable project. Apart, each refusal names the
// surface it hit. Either one still fails the read: a surface not read shows nothing agrees.
//
// A REFUSED FILE IS NOT AN ABSENT ONE. GitHub answers both with `null`, and says which in the
// reply's `errors`, so a refused bot configuration or preset fails the read. A preset's repository
// the token cannot see is the exception: GitHub answers NOT_FOUND, as for one that does not exist,
// so it is only noted.
//
// A BOT CONFIGURATION THAT DOES NOT PARSE is not store drift, so it does not fail the read; it
// is returned as a note the CLI prints, because a config nobody can read names labels nobody
// checks.

import JSON5 from 'json5';
import { parse as parseYaml } from 'yaml';

import { RATE_LIMIT_SELECTION } from '../board.js';
import { runGraphql, type VerbContext } from '../context.js';
import { graphqlString } from '../gh.js';
import type { LiveBotLabel, LiveField, LiveRepository, LiveStore, LiveWorkflow } from './diff.js';
import type { IssueSchema } from './types.js';

/** What the readers return beyond `LiveStore`: the node ids `apply` writes against. */
export interface LiveSnapshot extends LiveStore {
  organizationId: string;
  projectFields: LiveField[];
  issueFields: LiveField[];
  issueTypes: { name: string }[];
  repositories: LiveRepository[];
  botLabels: LiveBotLabel[];
  workflows: LiveWorkflow[];
  /** Repository name → node id. */
  repositoryIds: Map<string, string>;
  /** Bot configurations that could not be read, one line each. */
  notes: string[];
}

export type LiveRead = { ok: true; live: LiveSnapshot } | { ok: false; message: string[] };

/** A page cap: GitHub's connection maximum. More than this fails the read, never truncates. */
const PAGE = 100;

/**
 * The bot configuration files whose label names the rule "every label a bot's configuration
 * names must exist in the repository" is checked against, by alias.
 */
export const BOT_CONFIG_FILES = {
  dependabot: '.github/dependabot.yml',
  dependabotYaml: '.github/dependabot.yaml',
  renovate: 'renovate.json',
  renovateGithub: '.github/renovate.json',
  renovateJson5: 'renovate.json5',
  renovaterc: '.renovaterc',
  renovatercJson: '.renovaterc.json',
  releasePlease: '.github/release-please-config.json',
  releasePleaseRoot: 'release-please-config.json',
} as const;

type BotAlias = keyof typeof BOT_CONFIG_FILES;

/** How each file parses and which labels it names. */
const BOT_CONFIG_KIND: Record<BotAlias, 'dependabot' | 'renovate' | 'release-please'> = {
  dependabot: 'dependabot',
  dependabotYaml: 'dependabot',
  renovate: 'renovate',
  renovateGithub: 'renovate',
  renovateJson5: 'renovate',
  renovaterc: 'renovate',
  renovatercJson: 'renovate',
  releasePlease: 'release-please',
  releasePleaseRoot: 'release-please',
};

const ISSUE_FIELD_FRAGMENTS = ['IssueFieldDate', 'IssueFieldText', 'IssueFieldNumber', 'IssueFieldSingleSelect']
  .map((type) => `... on ${type} { id name dataType${type === 'IssueFieldSingleSelect' ? ' options { name description }' : ''} }`)
  .join(' ');

export function buildOrganizationQuery({ owner }: { owner: string }): string {
  return (
    `query { organization(login: ${graphqlString(owner)}) { id ` +
    `issueFields(first: 50) { totalCount nodes { __typename ${ISSUE_FIELD_FRAGMENTS} } } ` +
    `issueTypes(first: 25) { totalCount nodes { name } } } ${RATE_LIMIT_SELECTION} }`
  );
}

export function buildProjectFieldsQuery({ owner, projectNumber }: { owner: string; projectNumber: number }): string {
  return (
    `query { organization(login: ${graphqlString(owner)}) { projectV2(number: ${Number(projectNumber)}) { id ` +
    'fields(first: 50) { totalCount nodes { __typename ... on ProjectV2FieldCommon { id name dataType } ' +
    '... on ProjectV2SingleSelectField { options { id name color description } } } } } } ' +
    `${RATE_LIMIT_SELECTION} }`
  );
}

/** The project's built-in workflows, on their own: see the file header. */
export function buildProjectWorkflowsQuery({ owner, projectNumber }: { owner: string; projectNumber: number }): string {
  return (
    `query { organization(login: ${graphqlString(owner)}) { projectV2(number: ${Number(projectNumber)}) { ` +
    'workflows(first: 50) { totalCount nodes { name enabled } } } } ' +
    `${RATE_LIMIT_SELECTION} }`
  );
}

export function buildRepositoriesQuery({ owner }: { owner: string }): string {
  const blobs = (Object.entries(BOT_CONFIG_FILES) as [BotAlias, string][])
    .map(([alias, file]) => `${alias}: object(expression: ${graphqlString(`HEAD:${file}`)}) { ... on Blob { text } }`)
    .join(' ');
  return (
    `query { organization(login: ${graphqlString(owner)}) { ` +
    `repositories(first: ${PAGE}, isArchived: false) { totalCount nodes { id name ` +
    `labels(first: ${PAGE}) { totalCount nodes { name } } ${blobs} } } } ${RATE_LIMIT_SELECTION} }`
  );
}

/** A Renovate `local>` preset reference, resolved to the file it names. */
export interface PresetRef {
  owner: string;
  repo: string;
  file: string;
}

/**
 * `local>owner/repo`, `local>owner/repo:name` and `local>owner/repo//path/name`, as Renovate
 * resolves them: `default.json`, `name.json`, `path/name.json`. Anything else — `config:…`,
 * `github>…`, a tag suffix — is not resolved here, and names no label this check reads.
 */
export function parsePresetRef(reference: string): PresetRef | null {
  const match = /^local>([\w.-]+)\/([\w.-]+)(?:\/\/([\w./-]+)|:([\w.-]+))?$/.exec(reference);
  if (match === null) return null;
  const [, owner = '', repo = '', filePath, name] = match;
  const base = filePath ?? name ?? 'default';
  return { owner, repo, file: base.endsWith('.json') ? base : `${base}.json` };
}

export function buildPresetsQuery({ presets }: { presets: readonly PresetRef[] }): string {
  const parts = presets.map(
    (preset, index) =>
      `p${index}: repository(owner: ${graphqlString(preset.owner)}, name: ${graphqlString(preset.repo)}) { ` +
      `object(expression: ${graphqlString(`HEAD:${preset.file}`)}) { ... on Blob { text } } }`,
  );
  return `query { ${parts.join(' ')} ${RATE_LIMIT_SELECTION} }`;
}

function asStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** The labels a Renovate config names directly, and the `local>` presets it extends. */
export function renovateLabels(config: unknown): { labels: string[]; extends: string[] } {
  const record = (config ?? {}) as Record<string, unknown>;
  const rules = Array.isArray(record['packageRules']) ? (record['packageRules'] as unknown[]) : [];
  const labels = [
    ...asStrings(record['labels']),
    ...asStrings(record['addLabels']),
    ...rules.flatMap((rule) => {
      const entry = (rule ?? {}) as Record<string, unknown>;
      return [...asStrings(entry['labels']), ...asStrings(entry['addLabels'])];
    }),
  ];
  return { labels, extends: asStrings(record['extends']) };
}

/** The labels a `dependabot.yml` names: every update entry's `labels`. */
export function dependabotLabels(config: unknown): string[] {
  const updates = (config as { updates?: unknown } | null)?.updates;
  return Array.isArray(updates)
    ? updates.flatMap((update) => asStrings((update as { labels?: unknown } | null)?.labels))
    : [];
}

/**
 * The labels a release-please config names EXPLICITLY — `label`, `release-label` and
 * `extra-label`, each a comma-separated list. The tool's built-in defaults are not
 * configuration, and release-please creates them itself.
 */
export function releasePleaseLabels(config: unknown): string[] {
  const record = (config ?? {}) as Record<string, unknown>;
  return ['label', 'release-label', 'extra-label'].flatMap((key) =>
    asStrings(record[key]).flatMap((value) => value.split(',').map((label) => label.trim()).filter(Boolean)),
  );
}

interface Blob {
  text?: string;
}

type RepositoryNode = {
  id?: string;
  name?: string;
  labels?: { totalCount?: number; nodes?: ({ name?: string } | null)[] | null } | null;
} & Partial<Record<BotAlias, Blob | null>>;

/**
 * Why a listing cannot be read as complete, or null when it can. FAILS CLOSED: a connection
 * that reports no `totalCount` has not shown it is whole either.
 */
function truncated(what: string, total: number | undefined, got: number): string[] | null {
  if (typeof total !== 'number') {
    return [
      `issues schema: ${what} came back without a totalCount, so it cannot be shown to be complete.`,
      '  A partial listing cannot show an object is absent, so nothing was compared.',
    ];
  }
  if (total <= got) return null;
  return [
    `issues schema: ${what} listed ${got} of ${total}. A partial listing cannot show an object is absent,`,
    '  so nothing was compared. The reader needs to page this connection.',
  ];
}

function liveFieldsOf(nodes: unknown): LiveField[] {
  return (Array.isArray(nodes) ? nodes : []).flatMap((node) => {
    const field = node as {
      id?: string;
      name?: string;
      dataType?: string;
      options?: { name?: string; description?: string | null }[];
    } | null;
    if (typeof field?.name !== 'string' || typeof field.dataType !== 'string') return [];
    return [
      {
        ...(typeof field.id === 'string' ? { id: field.id } : {}),
        name: field.name,
        dataType: field.dataType,
        ...(Array.isArray(field.options)
          ? {
              options: field.options.flatMap((option) =>
                typeof option?.name === 'string'
                  ? [{ name: option.name, ...(typeof option.description === 'string' ? { description: option.description } : {}) }]
                  : [],
              ),
            }
          : {}),
      },
    ];
  });
}

/** Parse one bot configuration blob into the labels it names, or a note on why it cannot be read. */
function botConfig({
  alias,
  text,
  repository,
}: {
  alias: BotAlias;
  text: string;
  repository: string;
}): { labels: string[]; extends: string[] } | { note: string } {
  const file = BOT_CONFIG_FILES[alias];
  try {
    const kind = BOT_CONFIG_KIND[alias];
    if (kind === 'dependabot') return { labels: dependabotLabels(parseYaml(text)), extends: [] };
    // Renovate reads every one of its config files as JSON5, of which JSON is a subset.
    if (kind === 'renovate') return renovateLabels(JSON5.parse(text));
    return { labels: releasePleaseLabels(JSON.parse(text) as unknown), extends: [] };
  } catch (error) {
    return { note: `${repository}: ${file} does not parse (${(error as Error).message}); the labels it names were not checked.` };
  }
}

/** Read every surface the schema declares. */
export async function readLiveStore({
  context,
  schema,
}: {
  context: VerbContext;
  schema: IssueSchema;
}): Promise<LiveRead> {
  const owner = schema.organization;

  const organization = await runGraphql({ context, query: buildOrganizationQuery({ owner }) });
  if (!organization.ok) return { ok: false, message: [`issues schema: could not read organization ${owner}.`, ...organization.cause] };
  const org = (organization.data as {
    organization?: {
      id?: string;
      issueFields?: { totalCount?: number; nodes?: unknown[] } | null;
      issueTypes?: { totalCount?: number; nodes?: ({ name?: string } | null)[] } | null;
    } | null;
  }).organization;
  if (typeof org?.id !== 'string' || org.issueFields === null || org.issueFields === undefined || org.issueTypes === null || org.issueTypes === undefined) {
    return {
      ok: false,
      message: [
        `issues schema: organization ${owner} returned no issue fields or issue types — the token most likely cannot read them.`,
        ...organization.cause,
      ],
    };
  }
  const issueFields = liveFieldsOf(org.issueFields.nodes);
  const issueTypes = (org.issueTypes.nodes ?? []).flatMap((node) => (typeof node?.name === 'string' ? [{ name: node.name }] : []));
  const orgTruncation =
    truncated('organization issue fields', org.issueFields.totalCount, issueFields.length) ??
    truncated('organization issue types', org.issueTypes.totalCount, issueTypes.length);
  if (orgTruncation !== null) return { ok: false, message: orgTruncation };

  const projectName = `project ${owner}/${schema.project.number}`;
  /** GitHub's cause, or a line saying it gave none — never a guess at one. */
  const causeOr = (cause: string[], what: string): string[] => (cause.length > 0 ? cause : [`  GitHub returned no ${what} and gave no cause.`]);

  const project = await runGraphql({ context, query: buildProjectFieldsQuery({ owner, projectNumber: schema.project.number }) });
  const fieldsConnection = project.ok
    ? (project.data as { organization?: { projectV2?: { fields?: { totalCount?: number; nodes?: unknown[] } | null } | null } | null })
        .organization?.projectV2?.fields
    : null;
  if (fieldsConnection === null || fieldsConnection === undefined) {
    return {
      ok: false,
      message: [`issues schema: could not read the fields of ${projectName}, so nothing was compared.`, ...causeOr(project.cause, 'project fields')],
    };
  }
  const projectFields = liveFieldsOf(fieldsConnection.nodes);
  const fieldTruncation = truncated('project fields', fieldsConnection.totalCount, projectFields.length);
  if (fieldTruncation !== null) return { ok: false, message: fieldTruncation };

  const listedWorkflows = await runGraphql({ context, query: buildProjectWorkflowsQuery({ owner, projectNumber: schema.project.number }) });
  const workflowsConnection = listedWorkflows.ok
    ? (listedWorkflows.data as {
        organization?: {
          projectV2?: { workflows?: { totalCount?: number; nodes?: ({ name?: string; enabled?: boolean } | null)[] } | null } | null;
        } | null;
      }).organization?.projectV2?.workflows
    : null;
  if (workflowsConnection === null || workflowsConnection === undefined) {
    return {
      ok: false,
      message: [
        `issues schema: could not read the built-in workflows of ${projectName}, so nothing was compared.`,
        // Only when GitHub's refusal establishes it: a transport failure, a rate limit or an
        // empty reply says nothing about the token's permissions.
        ...(listedWorkflows.errors.some((error) => error.type === 'FORBIDDEN')
          ? ['  An App installation token needs Projects: write to read them; GitHub refuses them under Projects: read.']
          : []),
        ...causeOr(listedWorkflows.cause, 'workflows'),
      ],
    };
  }
  const workflows = (workflowsConnection.nodes ?? []).flatMap((node) =>
    typeof node?.name === 'string' && typeof node.enabled === 'boolean' ? [{ name: node.name, enabled: node.enabled }] : [],
  );
  const workflowTruncation = truncated('project workflows', workflowsConnection.totalCount, workflows.length);
  if (workflowTruncation !== null) return { ok: false, message: workflowTruncation };

  const listed = await runGraphql({ context, query: buildRepositoriesQuery({ owner }) });
  const connection = listed.ok
    ? (listed.data as { organization?: { repositories?: { totalCount?: number; nodes?: (RepositoryNode | null)[] } | null } | null })
        .organization?.repositories
    : null;
  if (connection === null || connection === undefined || !Array.isArray(connection.nodes)) {
    return { ok: false, message: [`issues schema: could not list the repositories of ${owner}.`, ...listed.cause] };
  }
  const nodes = connection.nodes.flatMap((node) => (typeof node?.name === 'string' && typeof node.id === 'string' ? [node] : []));
  const repoTruncation = truncated('repositories', connection.totalCount, nodes.length);
  if (repoTruncation !== null) return { ok: false, message: repoTruncation };

  if (listed.errors.length > 0) {
    const refused = listed.errors.flatMap(({ path }) => {
      const index = path?.find((part): part is number => typeof part === 'number');
      const name = index === undefined ? undefined : connection.nodes?.[index]?.name;
      if (name === undefined) return [];
      const file = path?.map((part) => BOT_CONFIG_FILES[part as BotAlias]).find((entry) => entry !== undefined);
      return [`  ${name}${file === undefined ? '' : `: ${file}`}`];
    });
    return {
      ok: false,
      message: [
        `issues schema: could not read everything asked of the repositories of ${owner}, so nothing was compared.`,
        ...new Set(refused),
        ...listed.cause,
      ],
    };
  }

  const repositories: LiveRepository[] = [];
  const repositoryIds = new Map<string, string>();
  const botLabels: LiveBotLabel[] = [];
  const notes: string[] = [];
  const presetUsers: { repository: string; source: string; preset: PresetRef }[] = [];

  for (const node of nodes) {
    const name = String(node.name);
    const labels = (node.labels?.nodes ?? []).flatMap((label) => (typeof label?.name === 'string' ? [label.name] : []));
    const labelTruncation = truncated(`${name}'s labels`, node.labels?.totalCount, labels.length);
    if (labelTruncation !== null) return { ok: false, message: labelTruncation };
    repositories.push({ name, labels });
    repositoryIds.set(name, String(node.id));

    for (const alias of Object.keys(BOT_CONFIG_FILES) as BotAlias[]) {
      const text = node[alias]?.text;
      if (typeof text !== 'string') continue;
      const source = BOT_CONFIG_FILES[alias];
      const parsed = botConfig({ alias, text, repository: name });
      if ('note' in parsed) {
        notes.push(parsed.note);
        continue;
      }
      for (const label of parsed.labels) botLabels.push({ repository: name, source, label });
      for (const reference of parsed.extends) {
        const preset = parsePresetRef(reference);
        if (preset !== null) presetUsers.push({ repository: name, source: `${source} → ${reference}`, preset });
      }
    }
  }

  if (presetUsers.length > 0) {
    const unique = [...new Map(presetUsers.map((user) => [`${user.preset.owner}/${user.preset.repo}/${user.preset.file}`, user.preset])).values()];
    const presets = await runGraphql({ context, query: buildPresetsQuery({ presets: unique }) });
    if (!presets.ok) return { ok: false, message: ['issues schema: could not read the Renovate presets the repositories extend.', ...presets.cause] };
    // NOT_FOUND is a repository that does not exist or that the token cannot see, only noted below; any other error
    // is a file not read.
    const unread = presets.errors.filter((error) => error.type !== 'NOT_FOUND');
    if (unread.length > 0) {
      const refused = unread.flatMap(({ field }) => {
        const preset = unique[Number(field?.slice(1))];
        return preset === undefined ? [] : [`  ${preset.owner}/${preset.repo}: ${preset.file}`];
      });
      return {
        ok: false,
        message: [
          'issues schema: could not read every Renovate preset the repositories extend, so nothing was compared.',
          ...refused,
          ...presets.cause,
        ],
      };
    }
    const texts = unique.map((_, index) => (presets.data[`p${index}`] as { object?: Blob | null } | null)?.object?.text);
    for (const user of presetUsers) {
      const index = unique.findIndex(
        (preset) => preset.owner === user.preset.owner && preset.repo === user.preset.repo && preset.file === user.preset.file,
      );
      const text = texts[index];
      if (typeof text !== 'string') {
        notes.push(`${user.repository}: ${user.source} does not resolve to a readable file; the labels it names were not checked.`);
        continue;
      }
      try {
        for (const label of renovateLabels(JSON5.parse(text)).labels) {
          botLabels.push({ repository: user.repository, source: user.source, label });
        }
      } catch (error) {
        notes.push(`${user.repository}: ${user.source} does not parse (${(error as Error).message}); the labels it names were not checked.`);
      }
    }
  }

  return {
    ok: true,
    live: { organizationId: org.id, projectFields, issueFields, issueTypes, repositories, botLabels, workflows, repositoryIds, notes },
  };
}
