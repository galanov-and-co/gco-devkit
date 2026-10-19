import { type ChildProcess, spawn } from 'node:child_process';

// Redocly CLI runs npm internally for update checks, which:
// 1. Prints "new version available" banners
// 2. Warns about pnpm-specific npm_config_* env vars npm doesn't recognize
// Fix both: disable update notifications and strip pnpm env vars.
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('npm_config_')),
);
cleanEnv['REDOCLY_TELEMETRY'] = 'off';

/** Every child `run` started that has not exited yet. */
const running = new Set<ChildProcess>();
/** Set by {@link stopRunning}: from then on `run` starts nothing. */
let stoppedBy: NodeJS.Signals | undefined;

/**
 * Forward `signal` to every running child and refuse to start another, so a caller that caught the signal can wait
 * for the work in flight to end before it puts the tree back. Without it a child signalled only through its parent
 * (a `kill <pid>`, a CI cancel) keeps writing after the parent has restored.
 */
export function stopRunning(signal: NodeJS.Signals): void {
  stoppedBy ??= signal;
  for (const child of running) child.kill(signal);
}

export function run(command: string, args: string[], cwd: string): Promise<void> {
  if (stoppedBy !== undefined) {
    return Promise.reject(
      new Error(`${command} ${args.join(' ')} not started: stopped by ${stoppedBy}`),
    );
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: cleanEnv,
      stdio: 'inherit',
    });
    running.add(child);

    child.on('error', (error) => {
      running.delete(child);
      reject(error);
    });

    child.on('exit', (code, signal) => {
      running.delete(child);
      if (code === 0) {
        resolve();
        return;
      }
      const how = signal === null ? `code ${String(code)}` : `signal ${signal}`;
      reject(new Error(`${command} ${args.join(' ')} failed with ${how}`));
    });
  });
}
