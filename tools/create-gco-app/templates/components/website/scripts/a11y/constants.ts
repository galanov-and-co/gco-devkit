// Configuration constants for accessibility testing
export const PORTS = {
  DEFAULT: 4321,
} as const;

/**
 * The address a preview server this check starts binds, the readiness probe
 * connects to, and the checked URLs name — one literal, so nothing resolves
 * `localhost`.
 *
 * Node resolves `localhost` differently for the two sides: `listen()` runs
 * `dns.lookup(address, { all: true })` and binds the first address that is not
 * IPv6 link-local (Node v26.9.0 `lib/net.js`), while `connect()` adds
 * `AI_ADDRCONFIG`, which drops `::1` in a container with no non-loopback IPv6
 * address. The server then sits on `::1` while the probe tries `127.0.0.1` alone
 * (galanov-and-co/gco-devkit#1020). IPv4 loopback is the one address every
 * runner container has.
 */
export const PREVIEW_HOST = '127.0.0.1';

export const TIMEOUTS = {
  /** Ceiling for `astro preview stop` (its graceful SIGTERM window is 5s). */
  SERVER_STOP_COMMAND: 30000,
  /** How long to keep polling for the server to accept connections before failing. */
  SERVER_READY: 30000,
  /**
   * How long a cleanly exited `astro preview` gets to bring up the daemon it
   * forked before the run is called a no-op. Short: on a version that
   * daemonizes, the foreground process only exits once its daemon is already
   * listening.
   */
  DAEMON_GRACE: 5000,
  /** How long to wait for the port to close after the server is stopped. */
  SERVER_RELEASE: 10000,
  PORT_CHECK: 3000,
  AXE_ANALYSIS: 30000,
} as const;

export const DEFAULTS = {
  CONCURRENCY: 3,
} as const;

export const DELAYS = {
  PORT_CHECK_INTERVAL: 250,
} as const;

export const FILES = {
  AXE_CONFIG: '.axe.json',
  DEFAULT_REPORT_DIR: '.a11y',
  DEFAULT_REPORT_FILENAME: 'accessibility-report',
  /**
   * Astro's preview lock file, relative to the project root. Astro 7.2+ writes
   * it from both the foreground and background paths and removes it on
   * `astro preview stop`; earlier 7.x writes none. Where it exists it is the
   * authoritative record of the port the server ACTUALLY bound.
   */
  PREVIEW_LOCK: '.astro/preview.json',
} as const;

export const LIMITS = {
  /** How much of the preview server's own output to keep for error messages. */
  CAPTURED_OUTPUT: 16000,
} as const;

export const VALIDATION = {
  PORT_MIN: 1000,
  PORT_MAX: 65535,
  TAG_PATTERN: /^[a-zA-Z0-9-]+$/,
} as const;
