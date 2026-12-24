/**
 * The spec's `cloudflareTokenSecret`: which GitHub secrets hold the project's own Cloudflare deploy tokens. One name
 * serves both environments; a project whose staging and production tokens have names of their own gives one each, so
 * no deploy reads the other environment's.
 */

export interface TokenSecrets {
  staging: string;
  production: string;
}

/** As the spec declares it, and as a rewrite of the spec keeps it. */
export type TokenSecretSpec = string | TokenSecrets;

/** A GitHub secret's name, since the generated workflows write it into an expression. */
function requireSecretName(name: unknown, where: string): string {
  if (typeof name !== 'string' || !/^(?!GITHUB_)[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`${where} must name a GitHub secret (capitals, digits and _); got ${JSON.stringify(name)}.`);
  }
  return name;
}

/**
 * `raw`, refused unless it is a secret's name or names one for exactly `staging` and `production`: an environment left
 * out would deploy with the shared token. `where` names the source in the refusal.
 */
export function requireTokenSecret(raw: unknown, where: string): TokenSecretSpec {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return requireSecretName(raw, where);
  if (Object.keys(raw).sort().join() !== 'production,staging') {
    throw new Error(
      `${where} must name one secret, or one each for "staging" and "production"; got ${JSON.stringify(raw)}.`,
    );
  }
  const { staging, production } = raw as Record<keyof TokenSecrets, unknown>;
  return {
    staging: requireSecretName(staging, `${where}, for staging,`),
    production: requireSecretName(production, `${where}, for production,`),
  };
}

/** `--cloudflare-token-secret`: `<name>`, or `staging=<name>,production=<name>`. */
export function parseTokenSecretFlag(value: string): TokenSecretSpec {
  const each = /^staging=(?<staging>[^,]*),production=(?<production>[^,]*)$/.exec(value)?.groups;
  return requireTokenSecret(each === undefined ? value : { ...each }, '--cloudflare-token-secret');
}

/** Each environment's secret, for the templates; undefined for a project on the shared token. */
export function tokenSecrets(spec: TokenSecretSpec | undefined): TokenSecrets | undefined {
  return typeof spec === 'string' ? { staging: spec, production: spec } : spec;
}
