/**
 * The exclusion issue: when a run leaves a shipped language over the qualification threshold, one issue per language
 * in gco-devkit, through the REST API with the operator's `gh` credentials. Title "`<tag>` fails language
 * qualification", label `language-qualification`, the product's evidence as the body; an open issue with that label
 * and title gets the evidence as a comment instead. A new issue follows capture: it also carries `needs-triage`, so
 * grooming lists it, `from-agent`, since no person filed it, and capture's default issue type, `Task`. Either way the
 * issue is then put on the `GCO Portfolio` project by `@galanov-and-co/issues`' `add`, which seeds `Status=Inbox` on
 * an issue carrying none
 * (work-tracking §1). A comment, like a capture's dedupe hit, relabels nothing. The owner's ruling closes the issue
 * through the registry PR that adds the `excluded` entry.
 *
 * The labels and the type are declared in `@galanov-and-co/issues`' `issue-schema.yaml`, and their names are read
 * from it by key (work-tracking §3); `issues schema apply` makes the labels. GitHub creates a missing label on a POST
 * that names it, so the run refuses to open an issue while the repository lacks any.
 *
 * The transport is injected, so tests replay recorded API responses, and a dry run reads (to find the issue) but
 * never writes: it returns the request it would have sent.
 */
import { execFile } from 'node:child_process';

import { closed } from '../check/qualify.js';
import type { LanguageRecord, ModelCell } from '../lock/format.js';
import type { Outcome } from './run.js';

export const ISSUE_REPO = 'repos/galanov-and-co/gco-devkit';
/** The exclusion label's key in the issue schema; its name is the schema's. */
export const ISSUE_LABEL_KEY = 'language-qualification';
const PAGE = 100;

/** What a new exclusion issue carries, by display name: its own label, capture's two labels and default type. */
export interface Vocabulary {
  readonly label: string;
  readonly triage: string;
  readonly origin: string;
  readonly type: string;
}

let vocabularyRead: Promise<Vocabulary> | undefined;

/** The names from `@galanov-and-co/issues`' shipped schema, read once. */
export function vocabulary(): Promise<Vocabulary> {
  vocabularyRead ??= (async () => {
    const { CODE_KEYS, loadSchema } = await import('@galanov-and-co/issues');
    const schema = loadSchema();
    const named = (entries: readonly { key: string; name: string }[], key: string): string => {
      const found = entries.find((entry) => entry.key === key);
      if (found === undefined) throw new Error(`@galanov-and-co/issues' issue schema declares no \`${key}\``);
      return found.name;
    };
    return {
      label: named(schema.labels, ISSUE_LABEL_KEY),
      triage: named(schema.labels, CODE_KEYS.labels.triage),
      origin: named(schema.labels, CODE_KEYS.labels.fromAgent),
      type: named(schema.issueTypes, CODE_KEYS.issueTypes.default),
    };
  })();
  return vocabularyRead;
}

/** The calls the module makes: two REST verbs, a label lookup and the project add. */
export interface GitHub {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
  /** Whether `repo` (`repos/<owner>/<name>`) carries the label `name`. */
  hasLabel(repo: string, name: string): Promise<boolean>;
  /** Puts `issue` (`owner/repo#N`) on the `GCO Portfolio` project; rejects when it could not. */
  board(issue: string): Promise<void>;
}

/** What the issue says: the product, the language, why it is over, its signals and its failing keys. */
export interface Evidence {
  readonly product: string;
  readonly tag: string;
  readonly over: string;
  readonly record: LanguageRecord;
  /** Keys disputed or failing language-ID in this run, with the reason. */
  readonly failing: readonly Outcome[];
  /** ISO date of the run. */
  readonly date: string;
  /** The run that found it, named in the first line; `gco-i18n translate` when not given. */
  readonly source?: string;
  /** The ruling the exclusion already stands under; without one, the owner rules on it. */
  readonly ruled?: string;
}

export interface IssueAction {
  readonly action: 'create' | 'comment';
  /** The issue commented on. */
  readonly number?: number;
  readonly path: string;
  readonly payload: Readonly<Record<string, unknown>>;
  /** False on a dry run: nothing was sent. */
  readonly sent: boolean;
  /** The created issue's or comment's URL, once sent. */
  readonly url?: string;
  /** The issue put on the project, `owner/repo#N`, once sent. */
  readonly boarded?: string;
}

export const issueTitle = (tag: string): string => `\`${tag}\` fails language qualification`;

const cellText = (cell: ModelCell | undefined): string => (cell === undefined ? '' : `${cell.row} (${cell.provider} ${cell.model})`);

/** A model's text as one Markdown table cell: its line breaks as spaces, its pipes escaped. */
const cellOf = (text: string): string => text.trim().replace(/\s*[\r\n]+\s*/g, ' ').replace(/\|/g, '\\|');

/** The issue body, and the comment body on an issue already open. */
export function issueBody(evidence: Evidence): string {
  const { record } = evidence;
  const rows = [
    `| Keys assessed | ${record.keys} | |`,
    `| Failing keys | ${record.failing} | |`,
    ...(record.lid === undefined ? [] : [`| Keys failing language-ID | ${record.lid.failed} | ${cellText(record.lid)} |`]),
    ...(record.disputed === undefined ? [] : [`| Keys disputed after their last review round | ${record.disputed.count} | ${cellText(record.disputed)} |`]),
    ...(record.verdict === undefined
      ? []
      : [`| Verdict | ${record.verdict.value}${record.verdict.reason === undefined ? '' : `: ${cellOf(record.verdict.reason)}`} | ${cellText(record.verdict)} |`]),
  ];
  // One line per key: a key failing language-ID and disputed too gives both reasons, so the lines count "Failing keys".
  const reasons = new Map<string, string[]>();
  for (const o of evidence.failing) reasons.set(o.key, [...(reasons.get(o.key) ?? []), o.reason]);
  const keys = [...reasons].map(([key, why]) => `- \`${key}\`: ${why.join('; ')}`);
  return [
    `\`${evidence.tag}\` is over the qualification threshold in ${evidence.product} (${evidence.source ?? 'gco-i18n translate'}, ${evidence.date}): ${closed(evidence.over)}`,
    '',
    '| Signal | Value | Cell |',
    '|---|---|---|',
    ...rows,
    ...(keys.length === 0 ? [] : ['', 'Failing keys in this run:', '', ...keys]),
    '',
    evidence.ruled === undefined
      ? `The owner rules on it. Excluding ${evidence.tag} is a registry PR adding its \`excluded\` entry, which closes this issue.`
      : `${evidence.tag} is excluded under ${evidence.ruled}. The registry PR adding its \`excluded\` entry closes this issue.`,
    '',
  ].join('\n');
}

interface Listed {
  readonly number: number;
  readonly title: string;
  readonly pull_request?: unknown;
}

/** The open issue carrying the label and `tag`'s title, reading every page. */
async function openIssue(github: GitHub, label: string, tag: string): Promise<number | undefined> {
  for (let page = 1; ; page += 1) {
    const listed = (await github.get(`${ISSUE_REPO}/issues?labels=${encodeURIComponent(label)}&state=open&per_page=${PAGE}&page=${page}`)) as Listed[];
    const found = listed.find((issue) => issue.pull_request === undefined && issue.title === issueTitle(tag));
    if (found !== undefined) return found.number;
    if (listed.length < PAGE) return undefined;
  }
}

const ISSUE_REF = ISSUE_REPO.replace(/^repos\//, '');

/**
 * Opens `evidence.tag`'s issue, or comments on the open one, then puts the issue on the project; on a dry run, returns
 * the request unsent.
 *
 * @throws Error naming the schema route when the repository lacks a label; nothing was sent.
 * @throws Error naming the issue, its URL and how to add it when the project add fails; the issue or comment was sent.
 */
export async function fileExclusion(github: GitHub, evidence: Evidence, options: { readonly dryRun: boolean }): Promise<IssueAction> {
  const { label, triage, origin, type } = await vocabulary();
  const missing: string[] = [];
  for (const name of [label, triage, origin]) if (!(await github.hasLabel(ISSUE_REPO, name))) missing.push(name);
  if (missing.length > 0) {
    const [they, are, them] = missing.length === 1 ? ['it', 'is', 'it'] : ['they', 'are', 'them'];
    throw new Error(
      `${ISSUE_REF} has no ${missing.map((name) => `\`${name}\``).join(' or ')} label, so no issue was opened: ` +
        `${they} ${are} declared in @galanov-and-co/issues' issue-schema.yaml, and \`pnpm exec issues schema apply --apply\` makes ${them}`,
    );
  }
  const body = issueBody(evidence);
  const number = await openIssue(github, label, evidence.tag);
  const planned: IssueAction =
    number === undefined
      ? { action: 'create', path: `${ISSUE_REPO}/issues`, payload: { title: issueTitle(evidence.tag), body, labels: [label, triage, origin], type }, sent: false }
      : { action: 'comment', number, path: `${ISSUE_REPO}/issues/${number}/comments`, payload: { body }, sent: false };
  if (options.dryRun) return planned;
  const answer = (await github.post(planned.path, planned.payload)) as { html_url?: string; number?: number };
  const sent: IssueAction = { ...planned, sent: true, ...(answer.html_url === undefined ? {} : { url: answer.html_url }) };
  const issue = number ?? answer.number;
  if (issue === undefined) throw new Error(`${planned.path}: GitHub returned no issue number, so the issue is not on the project`);
  const boarded = `${ISSUE_REF}#${String(issue)}`;
  try {
    await github.board(boarded);
  } catch (error) {
    const what = planned.action === 'create' ? 'was opened' : 'got the evidence as a comment';
    throw new Error(
      `${boarded} (https://github.com/${ISSUE_REF}/issues/${String(issue)}) ${what}, but it is not on the GCO Portfolio project: ` +
        `add it with \`pnpm exec issues add --issue ${boarded}\`.\n` +
        (error as Error).message,
    );
  }
  return { ...sent, boarded };
}

/** Runs `gh api` with `args`, `input` on stdin; resolves with its parsed JSON. */
function gh(args: readonly string[], input?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = execFile('gh', ['api', ...args], { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error !== null) reject(new Error(`gh api ${args.join(' ')}: ${String(stderr).trim() || error.message}`));
      else resolve(JSON.parse(String(stdout)) as unknown);
    });
    child.stdin?.end(input);
  });
}

/** `@galanov-and-co/issues`' `add` on `issue`, its log kept for the error. */
async function boardIssue(issue: string): Promise<void> {
  const { add, createVerbContext, EXIT_OK } = await import('@galanov-and-co/issues');
  const lines: string[] = [];
  const code = await add(createVerbContext({ flags: { issue }, log: (line = '') => void lines.push(line) }));
  if (code !== EXIT_OK) throw new Error(`issues add --issue ${issue} exited ${String(code)}:\n${lines.join('\n')}`);
}

/** The transport over the operator's `gh` credentials: REST through `gh api`, the project add through `issues add`. */
export const ghTransport = (): GitHub => ({
  get: (path) => gh([path]),
  post: (path, body) => gh(['-X', 'POST', path, '--input', '-'], JSON.stringify(body)),
  hasLabel: async (repo, name) => {
    try {
      await gh([`${repo}/labels/${encodeURIComponent(name)}`]);
      return true;
    } catch (error) {
      if ((error as Error).message.includes('HTTP 404')) return false;
      throw error;
    }
  },
  board: boardIssue,
});
