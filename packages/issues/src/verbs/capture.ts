import { dedupeMatches, flagEnabled, renderCaptureBody, type DedupeCandidate } from '../args.js';
import { RATE_LIMIT_SELECTION } from '../board.js';
import { FIELD_VALUES, ISSUE_TYPES, TRIAGE_LABEL } from '../constants.js';
import { ensureResolved, failLoud, refuse, runGraphql, type VerbContext } from '../context.js';
import { EXIT_OK, graphqlString, type ExitCode } from '../gh.js';
import { setField } from '../items.js';
import { buildAddItemMutation, buildCreateIssueMutation } from '../mutations.js';
import { USAGE } from '../usage.js';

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

/** The repository's node id and its triage label, plus the resolver when it is not loaded. */
export function buildCaptureLookupQuery({
  owner,
  repo,
  extra = '',
}: {
  owner: string;
  repo: string;
  extra?: string;
}): string {
  return (
    `query { repository(owner: ${graphqlString(owner)}, name: ${graphqlString(repo)}) { ` +
    `id label(name: ${graphqlString(TRIAGE_LABEL)}) { id } } ` +
    `${extra}${extra.length > 0 ? ' ' : ''}${RATE_LIMIT_SELECTION} }`
  );
}

/** The incident exception's refusal, or null when the flag pair is well-formed. */
function incidentRefusal(context: VerbContext): string[] | null {
  const { flags } = context;
  const priority = flags['priority'];
  const incident = flags['incident'] !== undefined && flagEnabled(flags['incident']);

  if (priority === undefined) {
    return flags['incident'] === undefined
      ? null
      : [
          'issues capture: --incident qualifies --priority and does nothing on its own.',
          '  An incident capture names its band: --priority <P0..P3> --incident.',
        ];
  }
  if (typeof priority !== 'string' || !(FIELD_VALUES.Priority as readonly string[]).includes(priority)) {
    return [
      `issues capture: \`${String(priority)}\` is not a valid Priority.`,
      `  Valid: ${FIELD_VALUES.Priority.join(', ')}`,
    ];
  }
  if (!incident) {
    return [
      'issues capture: capture never sets a Priority — grooming ranks an item against the queue.',
      '  The one exception is an incident capture (the red-main sweep): pass --incident with',
      '  --priority to state that this is one. Otherwise capture it, then groom it with',
      '  `pnpm issues:set --issue <ref> --priority <P0..P3> --rationale "…"`.',
    ];
  }
  return null;
}

interface CaptureLookup {
  repository?: { id?: string; label?: { id?: string } | null } | null;
}

/**
 * Capture a finding: dedupe, create the issue, add it to the project, set `Status=Inbox`.
 *
 * Priority and Effort are left EMPTY on purpose: relative impact is not knowable from inside
 * one item, and a capturing agent has exactly one item in context. The single exception is
 * `--priority <band> --incident`, the red-main sweep's incident capture (D16) — and it must
 * be stated with both flags, so a stray `--priority` cannot reach it.
 */
export async function capture(context: VerbContext): Promise<ExitCode> {
  const { flags, log } = context;
  const title = typeof flags['title'] === 'string' ? flags['title'].trim() : '';
  const repo = typeof flags['repo'] === 'string' ? flags['repo'].trim() : '';
  const type = typeof flags['type'] === 'string' ? flags['type'] : 'Task';

  if (title.length === 0 || repo.length === 0) {
    return refuse({ log, lines: ['issues capture: --title and --repo are both required.', USAGE] });
  }
  if (!(ISSUE_TYPES as readonly string[]).includes(type)) {
    return refuse({
      log,
      lines: [
        `issues capture: \`${type}\` is not an organisation issue type.`,
        `  Valid: ${ISSUE_TYPES.join(', ')}`,
      ],
    });
  }
  const refusal = incidentRefusal(context);
  if (refusal !== null) return refuse({ log, lines: refusal });
  const incidentPriority = typeof flags['priority'] === 'string' ? flags['priority'] : undefined;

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
  const candidates = (Array.isArray(nodes) ? (nodes as Array<Partial<DedupeCandidate> | null>) : []).flatMap(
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
  const labelId = repository?.label?.id;
  if (typeof labelId !== 'string') {
    return failLoud({
      log,
      message: [
        `issues capture: ${nameWithOwner} carries no \`${TRIAGE_LABEL}\` label, so a captured`,
        '  item could not be marked as ungroomed. Nothing was created.',
      ],
      item: itemText,
    });
  }

  const resolved = await ensureResolved(context);
  if (!resolved.ok) return failLoud({ log, message: resolved.message, item: itemText });
  const issueType = context.resolver.issueType(type);
  if (!issueType.ok) return failLoud({ log, message: issueType.message, item: itemText });
  const projectId = context.resolver.projectId();
  if (!projectId.ok) return failLoud({ log, message: projectId.message, item: itemText });

  const created = await runGraphql({
    context,
    query: buildCreateIssueMutation({ repositoryId, labelId, issueTypeId: issueType.issueTypeId }),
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
  const written = [`${url} was created, labelled \`${TRIAGE_LABEL}\``];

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
        '  its Status could not be set. Run `pnpm issues:add --issue <ref>` to seed it.',
        ...added.cause,
      ],
      item: itemText,
      written,
    });
  }
  written.push(`${url} was added to the project board`);

  const status = await setField({ context, itemId, field: 'Status', value: 'Inbox' });
  if (!status.ok) {
    return failLoud({
      log,
      message: [`issues capture: ${url} is on the board but has no Status.`, ...status.message],
      item: itemText,
      written,
    });
  }
  written.push(`${url}: Status = Inbox`);

  if (incidentPriority !== undefined) {
    const banded = await setField({ context, itemId, field: 'Priority', value: incidentPriority });
    if (!banded.ok) {
      return failLoud({
        log,
        message: [
          `issues capture: ${url} is on the board at Inbox, but its incident Priority was not set.`,
          ...banded.message,
        ],
        item: itemText,
        written,
      });
    }
    log(`Captured ${url} — Status=Inbox, ${TRIAGE_LABEL}, Priority=${incidentPriority} (incident), Effort empty.`);
    log('It is still ungroomed: rank it with `pnpm issues:set --issue <ref> --priority … --rationale "…"`.');
    return EXIT_OK;
  }

  log(`Captured ${url} — Status=Inbox, ${TRIAGE_LABEL}, Priority and Effort empty.`);
  log('Groom it with `pnpm issues:set --issue <ref> --priority <P0..P3> --rationale "…"`.');
  return EXIT_OK;
}
