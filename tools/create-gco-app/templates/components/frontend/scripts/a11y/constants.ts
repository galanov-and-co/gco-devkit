// Configuration constants for accessibility testing
export const PORTS = {
  DEFAULT: 4321,
} as const;

export const TIMEOUTS = {
  SERVER_STARTUP: 15000,
  SERVER_SHUTDOWN: 2000,
  FORCE_KILL_DELAY: 3000,
  PORT_CHECK: 3000,
  AXE_ANALYSIS: 30000,
} as const;

export const DEFAULTS = {
  CONCURRENCY: 3,
} as const;

export const DELAYS = {
  SERVER_INITIAL_WAIT: 2000,
  PORT_CHECK_INTERVAL: 1000,
  PORT_CHECK_START: 3000,
} as const;

export const FILES = {
  AXE_CONFIG: '.axe.json',
  DEFAULT_REPORT_DIR: '.a11y',
  DEFAULT_REPORT_FILENAME: 'accessibility-report',
} as const;

export const VALIDATION = {
  PORT_MIN: 1000,
  PORT_MAX: 65535,
  TAG_PATTERN: /^[a-zA-Z0-9-]+$/,
  PROCESS_NAME_PATTERN: /[^a-zA-Z0-9\s\-_.]/g,
} as const;
