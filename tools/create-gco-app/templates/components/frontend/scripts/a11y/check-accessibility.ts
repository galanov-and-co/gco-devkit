#!/usr/bin/env tsx
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { AccessibilityTester } from './accessibility-tester.ts';
import { ConfigLoadError, ConfigManager } from './config-manager.ts';
import { ReportGenerator } from './report-generator.ts';
import { ServerManager } from './server-manager.ts';

const serverManager = new ServerManager();
let shuttingDown = false;

/**
 * Stop the preview server, at most once.
 *
 * This used to live in a `finally` block guarding a `try` that ended in
 * `process.exit()` — which never runs it: `process.exit()` tears the process
 * down where it stands rather than unwinding, so the server survived every
 * single run. Every exit path now awaits this first.
 */
async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.info('Cleaning up resources...');
  await serverManager.cleanup();
}

/** Run the check. @returns the process exit code. */
async function run(): Promise<number> {
  console.log('♿ Starting Accessibility Check...\n');
  console.info('Starting accessibility check process');

  const configManager = new ConfigManager(import.meta.url);

  // Load configuration and ensure the report directory exists. A missing,
  // malformed or schema-invalid `.axe.json` throws `ConfigLoadError` here,
  // before any server starts — see `main`.
  console.info('Loading configuration...');
  const config = await configManager.loadConfig();
  const reportDir = await configManager.createReportDirectory();

  // Initialize modules with configuration
  const accessibilityTester = new AccessibilityTester(config);
  const reportGenerator = new ReportGenerator(config, reportDir);

  // Verify browser availability
  console.info('Verifying Playwright browser availability...');
  await accessibilityTester.verifyBrowserAvailable();

  // Reuse a preview server already running for this project, otherwise start one
  console.info('Checking for existing server...');
  const serverInfo =
    (await serverManager.checkExistingServer()) ?? (await serverManager.startPreviewServer());

  // Get URLs to test — on the origin the server ACTUALLY answers, not the port asked for
  const urls = configManager.getTestUrls(serverInfo.url);
  console.info('Test URLs configured', { count: urls.length, urls });

  // Run accessibility checks
  console.info('Running accessibility checks...');
  const report = await accessibilityTester.runAxeCheck(urls);

  // Generate and save the report
  console.info('Generating report...');
  await reportGenerator.generateReport(report, urls.length);

  // Display results
  reportGenerator.displayResults(report);

  return reportGenerator.getExitCode(report);
}

/**
 * Run the check, then stop the server.
 * @returns the process exit code; the entrypoint below exits with it.
 */
export async function main(): Promise<number> {
  let exitCode = 1;

  try {
    exitCode = await run();
  } catch (error) {
    if (error instanceof ConfigLoadError) {
      // The message names the file and the cause; a stack adds nothing.
      console.error(`❌ ${error.message}`);
    } else {
      console.error(
        'Accessibility check failed',
        {},
        error instanceof Error ? error : new Error(String(error)),
      );
      console.error('❌ Accessibility check failed:', error);
    }
    exitCode = 1;
  }

  await shutdown();
  return exitCode;
}

// Handle process interruption with structured logging
function handleSignal(signal: 'SIGINT' | 'SIGTERM'): void {
  console.info(`Received ${signal}, cleaning up...`);
  console.log(`\nℹ️ Received ${signal}, cleaning up...`);
  void shutdown().finally(() => process.exit(0));
}

/**
 * True when this file is the script being run (`pnpm a11y`), false when a unit
 * test imports `main`. Both sides are resolved to their real path: Node's ESM
 * loader realpaths `import.meta.url` but not `argv[1]`, and on macOS the temp
 * directory is reached through the `/var` → `/private/var` symlink. Comparing
 * them unresolved would make `pnpm a11y` there exit 0 having checked nothing.
 */
function isEntrypoint(): boolean {
  const script = process.argv[1];
  return script !== undefined && import.meta.url === pathToFileURL(realpathSync(script)).href;
}

if (isEntrypoint()) {
  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  main()
    .then((exitCode) => process.exit(exitCode))
    .catch((error: unknown) => {
      console.error(
        'Unhandled error in main process',
        {},
        error instanceof Error ? error : new Error(String(error)),
      );
      console.error(error);
      process.exit(1);
    });
}
