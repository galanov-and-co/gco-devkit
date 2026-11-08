/**
 * Public runtime configuration.
 *
 * `EXPO_PUBLIC_*` vars are inlined by Metro at build time and shipped in the JS
 * bundle in plaintext — configuration, never secrets (`portfolio/rules/mobile/security.md` §2). Runtime
 * secrets belong in expo-secure-store.
 */

/**
 * Resolve the API origin from the public env, with a local-stack default (Traefik on `HOST_PORT` 3000). The app
 * passes it to every generated client's `configure` at startup (`@/utils/api-clients`).
 */
export function resolveApiOrigin(): string {
  return process.env.EXPO_PUBLIC_API_ORIGIN ?? 'http://localhost:3000';
}

/** API origin for this build (Metro inlines the EXPO_PUBLIC_* value). */
export const apiOrigin: string = resolveApiOrigin();
