/**
 * The CI secrets' move to their full names (`portfolio/rules/secrets.md` §7, hub host plan 13.1), as data and pure
 * checks over a reusable's text.
 *
 * Two gco-devkit releases carry the move. In the first, every `gco-*` reusable that declares a renamed secret also
 * declares its full name, both `required: false`, and reads `secrets.<FULL> || secrets.<OLD>`, so each consumer
 * moves on its own. The second drops the old names.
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
 * falls back to. Each defaults to that secret's full name.
 */
export const SECRET_NAME_INPUTS: Readonly<Record<string, string>> = {
  CLOUDFLARE_API_TOKEN: 'cloudflare-api-token-secret',
  CLOUDFLARE_ACCOUNT_ID: 'cloudflare-account-id-secret',
};

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;

/** The `on.workflow_call` block of a workflow's text, or `undefined`. */
function workflowCall(text: string): Rec | undefined {
  return rec(rec(rec(parseYaml(text))?.['on'])?.['workflow_call']);
}

/**
 * What is wrong with a reusable's declarations: a renamed secret declared without its full name, or either of the
 * pair not `required: false`.
 */
export function declarationProblems(text: string): string[] {
  const secrets = rec(workflowCall(text)?.['secrets']) ?? {};
  const problems: string[] = [];
  for (const [old, full] of Object.entries(FULL_NAMES)) {
    if (!(old in secrets)) continue;
    if (!(full in secrets)) problems.push(`declares ${old} but not its full name ${full}`);
    for (const name of [old, full]) {
      if (name in secrets && rec(secrets[name])?.['required'] !== false)
        problems.push(`${name} must be required: false`);
    }
  }
  return problems;
}

/** Every `${{ … }}` expression on a line that is not a comment, trimmed. */
function expressions(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .flatMap((line) => [...line.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1]!.trim()));
}

/**
 * What is wrong with a reusable's reads: an expression naming a renamed secret that is not exactly
 * `secrets.<FULL> || secrets.<OLD>`, or, for a secret read through a name input,
 * `secrets[inputs.<input>] || secrets.<OLD>`.
 */
export function readProblems(text: string): string[] {
  const problems: string[] = [];
  for (const expr of expressions(text)) {
    for (const [old, full] of Object.entries(FULL_NAMES)) {
      if (!new RegExp(`\\bsecrets\\.${old}\\b`).test(expr)) continue;
      const allowed = [`secrets.${full} || secrets.${old}`];
      const input = SECRET_NAME_INPUTS[old];
      if (input) allowed.push(`secrets[inputs.${input}] || secrets.${old}`);
      if (!allowed.includes(expr)) problems.push(`reads ${old} as \`${expr}\`, not the full name first`);
    }
  }
  return problems;
}
