// The environment a vendor process gets (D15): a common allowlist plus the variables its declaration names, each only
// when set. No credential variable passes, so a subscription means the vendor CLI's stored login.

/** The variables every vendor process gets, with every `LC_*` by prefix. */
export const COMMON_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'TERM',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
] as const;

const allowed = (name: string, declared: readonly string[]): boolean =>
  name.startsWith('LC_') ||
  (COMMON_ENV as readonly string[]).includes(name) ||
  declared.includes(name);

/** The allowlisted entries of `env`, plus the declaration's own variables, each only when set. */
export function childEnv(
  env: Readonly<Record<string, string | undefined>>,
  declared: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && allowed(name, declared)) out[name] = value;
  }
  return out;
}

/** From a session's `childEnv`, only the names the declaration lists (D29). */
export function pick(
  env: Readonly<Record<string, string>> | undefined,
  names: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of names) {
    const value = env?.[name];
    if (value !== undefined) out[name] = value;
  }
  return out;
}
