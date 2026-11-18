/**
 * The CI secrets' move to their full names (`portfolio/rules/secrets.md` §7, hub host plan 13.1), as data and pure
 * checks over a reusable's text.
 *
 * Two gco-devkit releases carried the move. In the first, every `gco-*` reusable that declared a renamed secret also
 * declared its full name, both `required: false`, and read `secrets.<FULL> || secrets.<OLD>`, so each consumer
 * moved on its own. The second dropped the old names: a reusable declares and reads the full name alone.
 *
 * A leaf: `yaml` alone, so the default `pnpm test` imports nothing that builds a scaffold.
 */

import { parse as parseYaml } from 'yaml';

/**
 * Old name → full name (`<ITEM>__<VAULT>__<FIELD>`), as gco-infra's `ansible/vars/ci-secrets.yml` declares each
 * copy. `CLOUDFLARE_ACCOUNT_ID` maps to the one account-ID copy declared beside the account-wide token (gco-iam's
 * `prod`). `AUTH_SECRET` is absent: one caller supplies it, and it keeps its declared name.
 */
export const FULL_NAMES: Readonly<Record<string, string>> = {
  PACKAGES_READ_TOKEN: 'GH__CI__PACKAGES_R_TOKEN',
  LHCI_GITHUB_APP_TOKEN: 'GH__CI__LIGHTHOUSE_CI_TOKEN',
  GOOGLE_PSI_API_KEY: 'GOOGLE__CI__PSI_R_TOKEN',
  SENTRY_AUTH_TOKEN: 'SENTRY__CI__RW_TOKEN',
  CLOUDFLARE_API_TOKEN: 'CLOUDFLARE__CI__WORKERS_RW_TOKEN',
  CLOUDFLARE_ACCOUNT_ID: 'CLOUDFLARE__CI_PROD__ACCOUNT_ID',
  EXPO_TOKEN: 'EXPO__CI__RW_TOKEN',
  RELEASE_PLEASE_TOKEN: 'GH__CI__RELEASE_PLEASE_RW_TOKEN',
  GCO_APP_PRIVATE_KEY: 'GH__CI__ORG_BOT_PRIVATE_KEY',
};

/**
 * The inputs through which `gco-workers-deploy.yml` reads a Cloudflare secret by name, keyed by the old name each
 * replaced. Each defaults to that secret's full name.
 */
export const SECRET_NAME_INPUTS: Readonly<Record<string, string>> = {
  CLOUDFLARE_API_TOKEN: 'cloudflare-api-token-secret',
  CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account-id-secret',
};

/**
 * The old names the second release keeps as a fallback, each in exactly the reusables listed, until the hub plan
 * step named. `CLOUDFLARE__CI__WORKERS_RW_TOKEN` is shared only with the repositories selected for it, so a repository
 * outside that list (any new scaffold) reads an empty token without `|| secrets.CLOUDFLARE_API_TOKEN`.
 */
export const KEPT = {
  step: '13.6(b)',
  files: {
    CLOUDFLARE_API_TOKEN: [
      'gco-frontend-deploy-production.yml',
      'gco-frontend-deploy-staging.yml',
      'gco-release-deploy-staging.yml',
      'gco-website-deploy-production.yml',
      'gco-website-deploy-staging.yml',
      'gco-workers-deploy.yml',
    ],
  } as Readonly<Record<string, readonly string[]>>,
} as const;

/** The old names `KEPT` allows in the reusable `file`. */
export const keptIn = (file: string): string[] =>
  Object.entries(KEPT.files)
    .filter(([, files]) => files.includes(file))
    .map(([old]) => old);

/** The one read shape a kept old name may take: its full name, or the input naming it, then the old name. */
const keptReads = (old: string): string[] => {
  const fallback = ` || secrets.${old}`;
  const input = SECRET_NAME_INPUTS[old];
  return [
    `secrets.${FULL_NAMES[old]}${fallback}`,
    ...(input ? [`secrets[inputs.${input}]${fallback}`] : []),
  ];
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;

/** The `on.workflow_call` block of a workflow's text, or `undefined`. */
function workflowCall(text: string): Rec | undefined {
  return rec(rec(rec(parseYaml(text))?.['on'])?.['workflow_call']);
}

/**
 * What is wrong with a reusable's declarations: an old name declared that `kept` does not allow, or a full name (or
 * kept old name) not `required: false`.
 */
export function declarationProblems(text: string, kept: readonly string[] = []): string[] {
  const secrets = rec(workflowCall(text)?.['secrets']) ?? {};
  const problems: string[] = [];
  const optional = (name: string) => {
    if (name in secrets && rec(secrets[name])?.['required'] !== false)
      problems.push(`${name} must be required: false`);
  };
  for (const [old, full] of Object.entries(FULL_NAMES)) {
    if (kept.includes(old)) optional(old);
    else if (old in secrets) problems.push(`declares the old name ${old}; declare ${full} alone`);
    optional(full);
  }
  return problems;
}

/**
 * Every `${{ … }}` expression in the text, outside comment lines, whitespace collapsed. The whole text is scanned, so
 * an expression that spans lines is read whole.
 */
export function expressions(text: string): string[] {
  const code = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  return [...code.matchAll(/\$\{\{([\s\S]*?)\}\}/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim());
}

/** Whether an expression names the secret `name`, as `secrets.NAME`, `secrets['NAME']` or `secrets["NAME"]`. */
const names = (expr: string, name: string) =>
  new RegExp(`\\bsecrets\\s*(?:\\.\\s*${name}\\b|\\[\\s*(['"])${name}\\1\\s*\\])`).test(expr);

/**
 * What is wrong with a reusable's reads: an expression that names an old secret name, save a kept one in its one
 * fallback shape; where an old name is kept, a read of its full name (or its name input) without that fallback; or a
 * read through a name input that is not exactly `secrets[inputs.<input>]` (or, for a kept old name, that read and its
 * fallback).
 */
export function readProblems(text: string, kept: readonly string[] = []): string[] {
  const problems: string[] = [];
  for (const expr of expressions(text)) {
    for (const old of Object.keys(FULL_NAMES)) {
      if (names(expr, old) && !(kept.includes(old) && keptReads(old).includes(expr)))
        problems.push(`reads the old name ${old} in \`${expr}\``);
      else if (
        kept.includes(old) &&
        names(expr, FULL_NAMES[old]!) &&
        !keptReads(old).includes(expr)
      )
        problems.push(`reads ${FULL_NAMES[old]} without its kept fallback in \`${expr}\``);
    }
    for (const [old, input] of Object.entries(SECRET_NAME_INPUTS)) {
      const allowed = kept.includes(old) ? keptReads(old).slice(1) : [`secrets[inputs.${input}]`];
      if (expr.includes(`secrets[inputs.${input}]`) && !allowed.includes(expr))
        problems.push(`reads ${input} as \`${expr}\`, not \`secrets[inputs.${input}]\` alone`);
    }
  }
  return problems;
}

/** The old names a reusable declares or reads at all. */
export function oldNamesUsed(text: string): string[] {
  const secrets = rec(workflowCall(text)?.['secrets']) ?? {};
  const exprs = expressions(text);
  return Object.keys(FULL_NAMES).filter(
    (old) => old in secrets || exprs.some((e) => names(e, old)),
  );
}
