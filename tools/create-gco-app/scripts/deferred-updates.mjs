#!/usr/bin/env node
/**
 * Whether every deferred Renovate update is traceable to an open, labelled blocking issue, and opens no PR.
 *
 *   node tools/create-gco-app/scripts/deferred-updates.mjs --all
 *   node tools/create-gco-app/scripts/deferred-updates.mjs --local gco-devkit
 *
 * with `GH_TOKEN` (the token it reads GitHub with) and `ORG` (the organisation) in the environment.
 *
 * A deferred update is one a `packageRules` entry holds with `dependencyDashboardApproval: true`: Renovate opens no
 * branch and no PR for it, and lists it under Pending Approval on the repository's Dependency Dashboard. For each such
 * rule in effect in a repository, the repository's own `renovate.json` rules and the shared preset's
 * (`configs/renovate/default.json`, read from the working tree), this checks:
 *
 *   (a) the rule's `description` names its blocking issue, as an issue URL or `owner/repo#N` with `owner` the org;
 *   (b) each issue it names is open, and an issue, not a pull request;
 *   (c) each carries the `deferred-update` label;
 *   (d) no open pull request has a branch that belongs to the update.
 *
 * Every reference in the org that a rule's description names is a blocking issue. A reference outside the org (an
 * upstream fix, say) is context and is not read. Nothing reads issue text.
 *
 * A preset rule is in effect in a repository unless the repository's `renovate.json` turns it off: a later rule with
 * `dependencyDashboardApproval: false` and the same matchers. `GATES` are approval rules that hold an update for
 * review or a merge order, not for a blocker, and are not checked.
 *
 * `--all` checks every repository the token can list (`/installation/repositories`, an App installation token) whose
 * `renovate.json` extends the preset. `--local <repo>` checks that one repository with its `renovate.json` read from
 * the working tree, for a pull request: an issue in another repository that the token cannot read is a warning there,
 * not an error, since the weekly `--all` run reads it.
 *
 * REPOSITORY TEXT IS DATA. Descriptions and branch names are written by others. A workflow command starts at the
 * beginning of a line, so every value printed is escaped (`%`, CR, LF) and stays on the line it was put on.
 *
 * Node built-ins and the global `fetch` only, so the runner's own Node runs it with no install.
 */

import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LABEL = 'deferred-update';
export const PRESET = 'local>galanov-and-co/gco-devkit//configs/renovate/default';
export const PRESET_FILE = 'configs/renovate/default.json';
const API = 'https://api.github.com';

/**
 * Approval rules that hold an update for something other than a blocker, so they name no blocking issue: the preset
 * holds every major for review (gco-portfolio#236), and Renovate's own major waits until gco-devkit has merged the
 * same major. Matched on their matchers alone.
 */
export const GATES = [
  { matchUpdateTypes: ['major'] },
  { matchManagers: ['custom.regex'], matchDepNames: ['renovate'], matchUpdateTypes: ['major'] },
];

/** The workflow-command escaping of a value, so a value can never end the line it is printed on. */
export function escapeValue(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** The rule's matcher entries (`match*` and `exclude*` keys), canonical, so two rules compare as text. */
export function matcherKey(rule) {
  const entries = Object.keys(rule)
    .filter((key) => key.startsWith('match') || key.startsWith('exclude'))
    .sort()
    .map((key) => [key, rule[key]]);
  return JSON.stringify(entries);
}

/** A short, printable name for a rule: its group, or its matchers. */
export function ruleLabel(rule) {
  if (typeof rule.groupName === 'string') return `group "${rule.groupName}"`;
  return JSON.parse(matcherKey(rule))
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(',') : String(value)}`)
    .join(' ');
}

const GATE_KEYS = new Set(GATES.map(matcherKey));

/** The rules of a config that hold an update for approval, with their index, gates left out. */
export function approvalRules(config) {
  const rules = Array.isArray(config?.packageRules) ? config.packageRules : [];
  return rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule && rule.dependencyDashboardApproval === true && !GATE_KEYS.has(matcherKey(rule)));
}

/** Whether a repository config extends the shared preset, in its `local>` or `github>` form, at any `#ref`. */
export function extendsPreset(config) {
  const target = PRESET.slice('local>'.length);
  return (
    Array.isArray(config?.extends) &&
    config.extends.some(
      (entry) => typeof entry === 'string' && entry.replace(/^(?:local|github)>/, '').replace(/#.*$/, '') === target,
    )
  );
}

/** The `additionalBranchPrefix` values the configs set, at the top level or in a rule. */
export function branchPrefixes(...configs) {
  const prefixes = new Set();
  for (const config of configs) {
    for (const holder of [config, ...(Array.isArray(config?.packageRules) ? config.packageRules : [])])
      if (typeof holder?.additionalBranchPrefix === 'string' && holder.additionalBranchPrefix)
        prefixes.add(holder.additionalBranchPrefix);
  }
  return [...prefixes];
}

/** The preset approval rules still in effect under a repository config: those it does not turn off. */
export function effectivePresetRules(presetRules, repoConfig) {
  const repoRules = Array.isArray(repoConfig?.packageRules) ? repoConfig.packageRules : [];
  const off = new Set(repoRules.filter((rule) => rule && rule.dependencyDashboardApproval === false).map(matcherKey));
  return presetRules.filter(({ rule }) => !off.has(matcherKey(rule)));
}

/** The issues in `org` a description names, as `owner/repo#N`, deduplicated, in order. */
export function issueRefs(description, org) {
  if (typeof description !== 'string') return [];
  const refs = [];
  const pattern =
    /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull)\/(\d+)|(?<![\w/.-])([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)/g;
  for (const match of description.matchAll(pattern)) {
    const owner = match[1] ?? match[4];
    const repo = match[2] ?? match[5];
    const number = match[3] ?? match[6];
    if (owner.toLowerCase() !== org.toLowerCase()) continue;
    const ref = `${owner}/${repo}#${number}`;
    if (!refs.includes(ref)) refs.push(ref);
  }
  return refs;
}

function slug(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The branches Renovate would give the rule's update: `renovate/[additionalBranchPrefix][major-]<group slug>` for a
 * group (`major-` required when the rule holds majors alone), `renovate/[additionalBranchPrefix]<sanitized name>[-<n>.x]`
 * for each literal package name otherwise. `prefixes` are the `additionalBranchPrefix` values in the configs. A glob or
 * regex name outside a group gives no pattern. A package branch names only the new major, so a minor update of a held
 * package outside a group matches too; the shared preset groups minor and patch updates, so none is expected.
 */
export function branchPatterns(rule, prefixes = []) {
  const prefix = `^renovate/(?:${prefixes.map(escapeRegExp).join('|')})?`;
  const groupSlug =
    typeof rule.groupSlug === 'string' && rule.groupSlug
      ? rule.groupSlug
      : typeof rule.groupName === 'string'
        ? slug(rule.groupName)
        : '';
  if (groupSlug) {
    const updateTypes = Array.isArray(rule.matchUpdateTypes) ? rule.matchUpdateTypes : [];
    const majorOnly = updateTypes.length > 0 && updateTypes.every((type) => type === 'major');
    return [new RegExp(`${prefix}${majorOnly ? 'major-' : '(?:major-)?'}${escapeRegExp(groupSlug)}$`)];
  }
  const names = [...(rule.matchPackageNames ?? []), ...(rule.matchDepNames ?? [])].filter(
    (name) => typeof name === 'string' && !/[*?!{}]/.test(name) && !name.startsWith('/'),
  );
  return names.map((name) => {
    const sanitized = name.replace(/^@/, '').replace(/\//g, '-').toLowerCase();
    return new RegExp(`${prefix}${escapeRegExp(sanitized)}(?:-v?\\d+(?:\\.x)?)?$`);
  });
}

/** A GitHub REST reader: `get(path)` resolves to `{ status, body }`. */
export function githubReader(token, fetchImpl = fetch) {
  return async function get(path) {
    const response = await fetchImpl(`${API}${path}`, {
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    const body = response.status === 204 ? null : await response.json().catch(() => null);
    return { status: response.status, body };
  };
}

export async function readAll(get, path, pick) {
  const items = [];
  for (let page = 1; page <= 50; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const { status, body } = await get(`${path}${separator}per_page=100&page=${page}`);
    if (status !== 200) throw new Error(`GET ${path} answered ${status}`);
    const batch = pick(body);
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

/**
 * Checks the deferred updates of `repos`, each `{ name, config }`, against GitHub through `get`. `viewer` names the
 * one repository the token reads, on a pull request run; an issue elsewhere that it cannot read is a warning.
 * Returns `{ errors, warnings, checked }`; each message names the rule and what is missing.
 */
export async function check({ org, presetConfig, repos, get, viewer }) {
  const errors = [];
  const warnings = [];
  const presetRules = approvalRules(presetConfig);
  const issueCache = new Map();
  let checked = 0;

  async function readIssue(ref) {
    if (!issueCache.has(ref)) {
      const [, owner, repo, number] = /^([^/]+)\/([^#]+)#(\d+)$/.exec(ref);
      issueCache.set(ref, await get(`/repos/${owner}/${repo}/issues/${number}`));
    }
    return issueCache.get(ref);
  }

  async function checkRule(where, { rule, index }) {
    checked += 1;
    const name = `${where} packageRules[${index}] (${ruleLabel(rule)})`;
    const refs = issueRefs(rule.description, org);
    if (refs.length === 0) {
      errors.push(`${name}: its description names no blocking issue (an issue URL or ${org}/<repo>#<n>).`);
      return;
    }
    for (const ref of refs) {
      const { status, body } = await readIssue(ref);
      if (status !== 200 || !body) {
        const unreadable = `${name}: ${ref} could not be read (HTTP ${status}).`;
        const refRepo = /^[^/]+\/([^#]+)#/.exec(ref)[1];
        if ((status === 403 || status === 404) && viewer && refRepo.toLowerCase() !== viewer.toLowerCase())
          warnings.push(`${unreadable} This run's token reads ${viewer} only; the weekly run reads it.`);
        else errors.push(unreadable);
        continue;
      }
      if (body.pull_request) {
        errors.push(`${name}: ${ref} is a pull request, not an issue.`);
        continue;
      }
      if (body.state !== 'open') errors.push(`${name}: ${ref} is ${body.state}, not open.`);
      const labels = (body.labels ?? []).map((label) => (typeof label === 'string' ? label : label?.name));
      if (!labels.includes(LABEL)) errors.push(`${name}: ${ref} does not carry the ${LABEL} label.`);
    }
  }

  for (const entry of presetRules) await checkRule(`gco-devkit:${PRESET_FILE}`, entry);

  for (const { name: repo, config } of repos) {
    const own = approvalRules(config);
    for (const entry of own) await checkRule(`${repo}:renovate.json`, entry);

    const inEffect = [...effectivePresetRules(presetRules, config), ...own];
    const prefixes = branchPrefixes(presetConfig, config);
    const patterns = inEffect.flatMap(({ rule }) =>
      branchPatterns(rule, prefixes).map((pattern) => ({ pattern, rule })),
    );
    if (patterns.length === 0) continue;
    const pulls = await readAll(get, `/repos/${org}/${repo}/pulls?state=open`, (body) => body ?? []);
    for (const pull of pulls) {
      // Renovate opens its branches in this repository; a pull request from a fork is an outsider's, and naming its
      // branch like a held update must not fail the check. A head repository that cannot be read counts as a fork.
      if (pull?.head?.repo?.full_name?.toLowerCase() !== `${org}/${repo}`.toLowerCase()) continue;
      const branch = pull.head.ref;
      if (typeof branch !== 'string') continue;
      const hit = patterns.find(({ pattern }) => pattern.test(branch));
      if (hit)
        errors.push(
          `${repo}#${pull.number}: open pull request on ${branch}, a deferred update (${ruleLabel(hit.rule)}). If it was approved on the Dependency Dashboard, finish unblocking it: drop the approval rule and close or unlabel its blocking issue. Otherwise retitle it, close it and delete its branch.`,
        );
    }
  }
  return { errors, warnings, checked };
}

/** Renovate's repository config files, in the order Renovate looks for them. */
export const CONFIG_FILES = [
  'renovate.json',
  'renovate.json5',
  '.github/renovate.json',
  '.github/renovate.json5',
  '.gitlab/renovate.json',
  '.gitlab/renovate.json5',
  '.renovaterc',
  '.renovaterc.json',
  '.renovaterc.json5',
];

/**
 * A repository's Renovate config, or `undefined` when it has none. Any answer but 200 and 404, a JSON5 file, or a
 * file that does not parse throws: a repository whose config is unread must fail the run, not drop out of it.
 */
export async function readRepoConfig(get, org, repo) {
  for (const file of CONFIG_FILES) {
    const { status, body } = await get(`/repos/${org}/${repo}/contents/${file}`);
    if (status === 404) continue;
    if (status !== 200 || typeof body?.content !== 'string')
      throw new Error(`${repo}:${file} could not be read (HTTP ${status})`);
    if (file.endsWith('.json5')) throw new Error(`${repo}:${file} is JSON5, which this check does not read`);
    try {
      return JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
    } catch {
      throw new Error(`${repo}:${file} is not valid JSON`);
    }
  }
  return undefined;
}

export async function main(argv, env, get = env.GH_TOKEN ? githubReader(env.GH_TOKEN) : undefined, cwd = '.') {
  const org = env.ORG;
  const all = argv.includes('--all');
  const localIndex = argv.indexOf('--local');
  const local = localIndex >= 0 ? argv[localIndex + 1] : undefined;
  if (!get || !org || all === Boolean(local)) {
    console.log('::error::usage: deferred-updates.mjs --all | --local <repo>, with GH_TOKEN and ORG set');
    return 2;
  }
  const presetConfig = JSON.parse(readFileSync(path.join(cwd, PRESET_FILE), 'utf8'));
  const repos = [];
  if (local) {
    repos.push({ name: local, config: JSON.parse(readFileSync(path.join(cwd, 'renovate.json'), 'utf8')) });
  } else {
    // Filter after paging: readAll stops on a short page, so the page itself must be whole.
    const installed = await readAll(get, '/installation/repositories', (body) => body?.repositories ?? []);
    const names = installed.filter((repo) => !repo.archived).map((repo) => repo.name);
    for (const name of names.sort()) {
      const config = await readRepoConfig(get, org, name);
      if (config && extendsPreset(config)) repos.push({ name, config });
    }
  }
  const { errors, warnings, checked } = await check({ org, presetConfig, repos, get, viewer: local });
  for (const warning of warnings) console.log(`::warning title=Deferred update::${escapeValue(warning)}`);
  for (const error of errors) console.log(`::error title=Deferred update::${escapeValue(error)}`);
  console.log(
    escapeValue(
      `Checked ${checked} deferred-update rule(s) across ${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'} (${repos.map((repo) => repo.name).join(', ')}): ${errors.length} problem(s), ${warnings.length} warning(s).`,
    ),
  );
  return errors.length > 0 ? 1 : 0;
}

const invoked = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (invoked) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (error) => {
      console.log(`::error title=Deferred update::${escapeValue(`The check could not run: ${error.message}`)}`);
      process.exit(2);
    },
  );
}
