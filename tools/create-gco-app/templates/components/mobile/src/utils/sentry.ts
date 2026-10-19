import * as Sentry from '@sentry/react-native';

/**
 * Initialize Sentry crash reporting (`portfolio/rules/mobile/tech-stack.md` §4). A crashed mobile app writes
 * no logs anywhere we can see, so this is the mobile analog of the worker's
 * mandatory structured logging.
 *
 * DSN unset → `enabled: false`, so a scaffold with no Sentry project configured
 * makes ZERO network calls. `environment` comes from the public env (set per
 * EAS build profile); the release is auto-derived from the build.
 */
export function initSentry(): void {
  const dsn = process.env.EXPO_PUBLIC_SENTRY_DSN;
  Sentry.init({
    dsn,
    enabled: Boolean(dsn),
    environment: process.env.EXPO_PUBLIC_APP_ENV ?? 'development',
    // Performance tracing is opt-in — keep it off by default to avoid overhead
    // and unnecessary PII surface; turn on per app if needed.
    tracesSampleRate: 0,
  });
}

export { Sentry };
