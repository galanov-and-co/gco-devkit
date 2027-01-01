import { dedupeMatches, flagEnabled, renderCaptureBody, type DedupeCandidate } from '../args.js';
import { labelAlias, RATE_LIMIT_SELECTION } from '../board.js';
import { ensureResolved, failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, graphqlString, type ExitCode } from '../gh.js';
import { writeField } from '../items.js';
import { buildAddItemMutation, buildCreateIssueMutation } from '../mutations.js';
import {
  bothForms,
  defaultIssueType,
  fieldName,
  optionsWrittenBy,
  originLabels,
  priorityPlaceholder,
  resolveChoice,
  statusPick,
  triageLabel,
} from '../schema/vocabulary.js';
import { usage } from '../usage.js';

/** How many open issues the dedupe search compares the title against. */
const DEDUPE_CANDIDATES = 10;

/**
 * The dedupe search — the one request in the `search` pool. `$q` is a variable.
 *
 * `ISSUE_ADVANCED`, because that is the search `gh search issues` used (`advanced_search=true`
 * on the REST call, captured with GH_DEBUG 2026-09-15), and the grouping and phrase syntax of
 * `dedupeSearchText` is defined for it.
 */
export function buildDedupeSearchQuery(): string {
  return (
    `query($q: String!) { search(type: ISSUE_ADVANCED, query: $q, first: ${DEDUPE_CANDIDATES}) { nodes { ` +
    '... on Issue { number title url repository { nameWithOwner } } } } ' +
    `${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * The dedupe search's text, exactly as `gh search issues <title> --owner <o> --state open`
 * built it: `( "<title>" ) state:open type:issue user:<owner>`.
 *
 * THE TITLE IS ONE QUOTED PHRASE. Unquoted, a title reading `Flaky is:closed repo:x` would
 * have run as qualifiers and searched somewhere else entirely. An embedded quote or backslash
 * is escaped (`JSON.stringify` escapes exactly what `gh`'s Go `%q` does for a one-line title),
 * so nothing in the title can close the phrase early.
 */
export function dedupeSearchText({ title, owner }: { title: string; owner: string }): string {
  return `( ${JSON.stringify(title)} ) state:open type:issue user:${owner}`;
}

/** The repository's node id and the labels a capture applies, aliased in order, plus the resolver when it is not loaded. */
export function buildCaptureLookupQuery({
  owner,
  repo,
  labels,
  extra = '',
}: {
  owner: string;
  repo: string;
  /** The labels' display names, from the schema. */
  labels: readonly string[];
  extra?: string;
}): string {
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repo)}) { ` +
    `id ${labels.map((name, index) => `${labelAlias(index)}: label(name: ${graphqlString(name)}) { id } `).join('')}} ` +
    `${extra}${extra.length > 0 ? ' ' : ''}${RATE_LIMIT_SELECTION} }`
  );
}

/**
 * The incident exception: the band `--priority` names (by key or name) when the flag pair is
 * well-formed, no band when neither flag is given, or the refusal.
 */
function incidentBand(context: VerbContext): { refusal: string[] } | { band: string | undefined } {
  const { flags, schema } = context;
  const priority = flags['priority'];
  const incident = flags['incident'] !== undefined && flagEnabled(flags['incident']);

  if (priority === undefined) {
    return flags['incident'] === undefined
      ? { band: undefined }
      : {
          refusal: [
            'issues capture: --incident qualifies --priority and does nothing on its own.',
            `  An incident capture names its band: --priority ${priorityPlaceholder(schema)} --incident.`,
          ],
        };
  }
  const bands = optionsWrittenBy(schema, { field: 'priority', verb: 'capture' });
  const chosen = typeof priority === 'string' ? resolveChoice(bands, priority) : null;
  if (chosen === null) {
    return {
      refusal: [
        `issues capture: \`${String(priority)}\` is not a valid ${fieldName(schema, 'priority')}.`,
        `  Valid: ${bothForms(bands)}`,
      ],
    };
  }
  if (!incident) {
    return { refusal: [
      `issues capture: capture never sets a ${fieldName(schema, 'priority')} — grooming ranks an item against the queue.`,
      '  The one exception is an incident capture (the red-main sweep): pass --incident with',
      '  --priority to state that this is one. Otherwise capture it, then groom it with',
      `  \`pnpm issues:set --issue <ref> --priority ${priorityPlaceholder(schema)} --rationale "…"\`.`,
    ] };
  }
  return { band: chosen.name };
}

interface CaptureLookup {
  repository?: ({ id?: string } & Record<string, unknown>) | null;
}

/**
 * Capture a finding: dedupe, create the issue, add it to the project, set `Status=Inbox`.
 *
 * Priority and Effort are left EMPTY on purpose: relative impact is not knowable from inside
 * one item, and a capturing agent has exactly one item in context. The single exception is
 * `--priority <band> --incident`, the red-main sweep's incident capture — and it must
 * be stated with both flags, so a stray `--priority` cannot reach it.
 */
export async function capture(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;
  const title = typeof flags['title'] === 'string' ? flags['title'].trim() : '';
  const repo = typeof flags['repo'] === 'string' ? flags['repo'].trim() : '';
  const { schema } = context;
  const requestedType = typeof flags['type'] === 'string' ? flags['type'] : defaultIssueType(schema);

  if (title.length === 0 || repo.length === 0) {
    return refuse({ log, lines: ['issues capture: --title and --repo are both required.', usage(schema)] });
  }
  const chosenType = resolveChoice(schema.issueTypes, requestedType);
  if (chosenType === null) {
    return refuse({
      log,
      lines: [
        `issues capture: \`${requestedType}\` is not an organisation issue type.`,
        `  Valid: ${bothForms(schema.issueTypes)}`,
      ],
    });
  }
  const type = chosenType.name;
  const incident = incidentBand(context);
  if ('refusal' in incident) return refuse({ log, lines: incident.refusal });
  const incidentPriority = incident.band;
  const triage = triageLabel(schema);
  const origin = originLabels(schema)[flagEnabled(flags['from-human']) ? 'human' : 'agent'];
  const labels = [triage, origin];
  const statusField = fieldName(schema, 'status');
  const entry = statusPick(schema, { role: 'entry-state' }).name;
  const priorityField = fieldName(schema, 'priority');

  const [repoOwner, repoName] = repo.includes('/')
    ? (repo.split('/', 2) as [string, string])
    : [context.owner, repo];
  const nameWithOwner = `${repoOwner}/${repoName}`;
  const body = renderCaptureBody({
    body: flags['body'],
    source: 'issues capture',
    capturedAt: context.today(),
    ...(incidentPriority === undefined ? {} : { incidentPriority }),
  });
  const itemText = [
    `repo:  ${nameWithOwner}`,
    `type:  ${type}`,
    ...(incidentPriority === undefined ? [] : [`priority: ${incidentPriority} (incident)`]),
    `title: ${title}`,
    '',
    body,
  ];

  const search = await runGraphql({
    context,
    query: buildDedupeSearchQuery(),
    variables: { q: dedupeSearchText({ title, owner: context.owner }) },
  });
  if (!search.ok) {
    return failLoud({
      log,
      message: [
        'issues capture: the duplicate search failed, so nothing was created — an unchecked',
        '  capture is how the same finding gets filed twice.',
        ...search.cause,
      ],
      item: itemText,
    });
  }

  const nodes = (search.data as { search?: { nodes?: unknown } }).search?.nodes;
  const candidates = (Array.isArray(nodes) ? (nodes as (Partial<DedupeCandidate> | null)[]) : []).flatMap(
    (node) =>
      typeof node?.title === 'string' && typeof node.number === 'number'
        ? [{ number: node.number, title: node.title, url: String(node.url ?? '') }]
        : [],
  );
  const matches = dedupeMatches({ title, candidates });
  if (matches.length > 0 && !flagEnabled(flags['force'])) {
    return refuse({
      log,
      lines: [
        'issues capture: this looks like something already on the board:',
        ...matches.map((match) => `  ${match.url}  ${match.title}`),
        '  Comment on it instead, or re-run with --force if it is genuinely distinct.',
      ],
    });
  }

  const lookup = await runGraphql({
    context,
    query: buildCaptureLookupQuery({
      owner: repoOwner,
      repo: repoName,
      labels,
      extra: context.resolver.selection(),
    }),
  });
  if (!lookup.ok) {
    return failLoud({
      log,
      message: ['issues capture: could not read the repository.', ...lookup.cause],
      item: itemText,
    });
  }
  context.resolver.absorb(lookup.data);
  const repository = (lookup.data as CaptureLookup).repository;
  const repositoryId = repository?.id;
  if (typeof repositoryId !== 'string') {
    return failLoud({
      log,
      message: [
        `issues capture: ${nameWithOwner} does not exist, or is not visible to this token.`,
        '  Check --repo — it is the bare repository name, such as `gco-devkit`.',
      ],
      item: itemText,
    });
  }
  const labelIds: string[] = [];
  for (const [index, name] of labels.entries()) {
    const id = (repository?.[labelAlias(index)] as { id?: unknown } | null | undefined)?.id;
    if (typeof id !== 'string') {
      return failLoud({
        log,
        message: [
          `issues capture: ${nameWithOwner} carries no \`${name}\` label. Nothing was created.`,
          '  `pnpm exec issues schema apply --apply` creates it.',
        ],
        item: itemText,
      });
    }
    labelIds.push(id);
  }

  const resolved = await ensureResolved(context);
  if (!resolved.ok) return failLoud({ log, message: resolved.message, item: itemText });
  const issueType = context.resolver.issueType(type);
  if (!issueType.ok) return failLoud({ log, message: issueType.message, item: itemText });
  const projectId = context.resolver.projectId();
  if (!projectId.ok) return failLoud({ log, message: projectId.message, item: itemText });

  const created = await runGraphql({
    context,
    query: buildCreateIssueMutation({ repositoryId, labelIds, issueTypeId: issueType.issueTypeId }),
    variables: { title, body },
  });
  const issue = created.ok
    ? (created.data['createIssue'] as { issue?: { id?: string; url?: string } } | null)?.issue
    : undefined;
  if (!created.ok || typeof issue?.id !== 'string') {
    return failLoud({
      log,
      message: ['issues capture: the issue was not created.', ...created.cause],
      item: itemText,
    });
  }
  const url = String(issue.url ?? '');
  // From here the issue EXISTS: every failure below names it, so nobody files it a second time.
  const written = [`${url} was created, labelled \`${triage}\` and \`${origin}\``];

  const added = await runGraphql({
    context,
    query: buildAddItemMutation({ projectId: projectId.projectId, contentId: issue.id }),
  });
  if (!added.ok || added.data['addProjectV2ItemById'] === null) {
    return failLoud({
      log,
      message: [
        `issues capture: ${url} was created but could NOT be added to the project — it is`,
        '  invisible to the board until you run `pnpm issues:add --issue <ref>`.',
        ...added.cause,
      ],
      item: itemText,
      written,
    });
  }
  const itemId = (added.data['addProjectV2ItemById'] as { item?: { id?: unknown } } | null)?.item?.id;
  if (typeof itemId !== 'string' || itemId.length === 0) {
    return failLoud({
      log,
      message: [
        `issues capture: ${url} was sent to the project, but the API returned no item id, so`,
        `  its ${statusField} could not be set. Run \`pnpm issues:add --issue <ref>\` to seed it.`,
        ...added.cause,
      ],
      item: itemText,
      written,
    });
  }
  written.push(`${url} was added to the project board`);

  const status = await writeField({ context, target: { itemId, issueId: issue.id }, key: 'status', value: entry });
  if (!status.ok) {
    return failLoud({
      log,
      message: [`issues capture: ${url} is on the board but has no ${statusField}.`, ...status.message],
      item: itemText,
      written,
    });
  }
  written.push(`${url}: ${statusField} = ${entry}`);

  if (incidentPriority !== undefined) {
    const banded = await writeField({
      context,
      target: { itemId: String(itemId), issueId: issue.id },
      key: 'priority',
      value: incidentPriority,
    });
    if (!banded.ok) {
      return failLoud({
        log,
        message: [
          `issues capture: ${url} is on the board at ${entry}, but its incident ${priorityField} was not set.`,
          ...banded.message,
        ],
        item: itemText,
        written,
      });
    }
    log(`Captured ${url} — ${statusField}=${entry}, ${triage}, ${origin}, ${priorityField}=${incidentPriority} (incident), ${fieldName(schema, 'effort')} empty.`);
    log('It is still ungroomed: rank it with `pnpm issues:set --issue <ref> --priority … --rationale "…"`.');
    return EXIT_OK;
  }

  log(`Captured ${url} — ${statusField}=${entry}, ${triage}, ${origin}, ${priorityField} and ${fieldName(schema, 'effort')} empty.`);
  log(`Groom it with \`pnpm issues:set --issue <ref> --priority ${priorityPlaceholder(schema)} --rationale "…"\`.`);
  return EXIT_OK;
}
