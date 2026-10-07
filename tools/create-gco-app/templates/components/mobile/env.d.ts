// Typed public env vars. Declaring them as named properties (not an index
// signature) lets source read `process.env.EXPO_PUBLIC_*` with DOT access —
// required by Metro's static inlining and enforced by `expo/no-dynamic-env-var`
// — while still satisfying the strict `noPropertyAccessFromIndexSignature`
// compiler option. Add each new EXPO_PUBLIC_* var here.
declare namespace NodeJS {
  interface ProcessEnv {
    EXPO_PUBLIC_API_BASE_URL?: string;
    EXPO_PUBLIC_APP_ENV?: string;
    EXPO_PUBLIC_SENTRY_DSN?: string;
  }
}
