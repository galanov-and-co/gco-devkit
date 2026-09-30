/**
 * The exclusion issue (open-questions.md Q3, ruled 2026-09-27): when a run leaves a shipped language over the
 * qualification threshold, one issue per language in gco-devkit, through the REST API with the operator's `gh`
 * credentials. Title "`<tag>` fails language qualification", label `language-qualification`, the product's evidence
 * as the body; an open issue with that label and title gets the evidence as a comment instead. The owner's ruling
 * closes it through the registry PR that adds the `excluded` entry.
 *
 * The transport is injected, so tests replay recorded API responses, and a dry run reads (to find the issue) but
 * never writes: it returns the request it would have sent.
 */
import { execFile } from 'node:child_process';

import type { LanguageRecord, ModelCell } from '../lock/format.js';
import type { Outcome } from './run.js';

export const ISSUE_REPO = 'repos/galanov-and-co/gco-devkit';
export const ISSUE_LABEL = 'language-qualification';
const PAGE = 100;

/** The two REST calls the module makes. */
export interface GitHub {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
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
}

export const issueTitle = (tag: string): string => `\`${tag}\` fails language qualification`;

const cellText = (cell: ModelCell | undefined): string => (cell === undefined ? '' : `${cell.row} (${cell.provider} ${cell.model})`);

/** The issue body, and the comment body on an issue already open. */
export function issueBody(evidence: Evidence): string {
  const { record } = evidence;
  const rows = [
    `| Keys assessed | ${record.keys} | |`,
    `| Failing keys | ${record.failing} | |`,
    ...(record.lid === undefined ? [] : [`| Language-ID failures | ${record.lid.failed} | ${cellText(record.lid)} |`]),
    ...(record.disputed === undefined ? [] : [`| Disputed after two rounds | ${record.disputed.count} | ${cellText(record.disputed)} |`]),
    ...(record.verdict === undefined
      ? []
      : [`| Verdict | ${record.verdict.value}${record.verdict.reason === undefined ? '' : `: ${record.verdict.reason}`} | ${cellText(record.verdict)} |`]),
  ];
  const keys = evidence.failing.map((o) => `- \`${o.key}\`: ${o.reason}`);
  return [
    `\`${evidence.tag}\` is over the qualification threshold in ${evidence.product} (gco-i18n translate, ${evidence.date}): ${evidence.over}.`,
    '',
    '| Signal | Value | Cell |',
    '|---|---|---|',
    ...rows,
    ...(keys.length === 0 ? [] : ['', 'Failing keys in this run:', '', ...keys]),
    '',
    `The owner rules on it. Excluding ${evidence.tag} is a registry PR adding its \`excluded\` entry, which closes this issue.`,
    '',
  ].join('\n');
}

interface Listed {
  readonly number: number;
  readonly title: string;
  readonly pull_request?: unknown;
}

/** The open issue carrying the label and `tag`'s title, reading every page. */
async function openIssue(github: GitHub, tag: string): Promise<number | undefined> {
  for (let page = 1; ; page += 1) {
    const listed = (await github.get(`${ISSUE_REPO}/issues?labels=${ISSUE_LABEL}&state=open&per_page=${PAGE}&page=${page}`)) as Listed[];
    const found = listed.find((issue) => issue.pull_request === undefined && issue.title === issueTitle(tag));
    if (found !== undefined) return found.number;
    if (listed.length < PAGE) return undefined;
  }
}

/** Opens `evidence.tag`'s issue, or comments on the open one; on a dry run, returns the request unsent. */
export async function fileExclusion(github: GitHub, evidence: Evidence, options: { readonly dryRun: boolean }): Promise<IssueAction> {
  const body = issueBody(evidence);
  const number = await openIssue(github, evidence.tag);
  const planned: IssueAction =
    number === undefined
      ? { action: 'create', path: `${ISSUE_REPO}/issues`, payload: { title: issueTitle(evidence.tag), body, labels: [ISSUE_LABEL] }, sent: false }
      : { action: 'comment', number, path: `${ISSUE_REPO}/issues/${number}/comments`, payload: { body }, sent: false };
  if (options.dryRun) return planned;
  const answer = (await github.post(planned.path, planned.payload)) as { html_url?: string };
  return { ...planned, sent: true, ...(answer.html_url === undefined ? {} : { url: answer.html_url }) };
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

/** The REST transport over the operator's `gh` credentials. */
export const ghTransport = (): GitHub => ({
  get: (path) => gh([path]),
  post: (path, body) => gh(['-X', 'POST', path, '--input', '-'], JSON.stringify(body)),
});
