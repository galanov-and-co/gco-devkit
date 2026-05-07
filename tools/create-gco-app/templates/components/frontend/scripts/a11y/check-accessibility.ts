#!/usr/bin/env tsx
import { AccessibilityTester } from './accessibility-tester.ts';
import { ConfigManager } from './config-manager.ts';
import { DELAYS } from './constants.ts';
import { ReportGenerator } from './report-generator.ts';
import { ServerManager } from './server-manager.ts';

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  console.log('♿ Starting Accessibility Check...\n');
  console.info('Starting accessibility check process');

  const configManager = new ConfigManager(import.meta.url);
  const serverManager = new ServerManager();
  let accessibilityTester: AccessibilityTester;
  let reportGenerator: ReportGenerator;

  try {
    // Load configuration and ensure the report directory exists
    console.info('Loading configuration...');
    const config = await configManager.loadConfig();
    const reportDir = await configManager.createReportDirectory();

    // Initialize modules with configuration
    accessibilityTester = new AccessibilityTester(config);
    reportGenerator = new ReportGenerator(config, reportDir);

    // Verify browser availability
    console.info('Verifying Playwright browser availability...');
    await accessibilityTester.verifyBrowserAvailable();

    // Check if a server is already running (CI environment)
    console.info('Checking for existing server...');
    let serverInfo = await serverManager.checkExistingServer();

    if (!serverInfo) {
      serverInfo = await serverManager.startPreviewServer();

      // Wait a bit more for the server to fully start
      await sleep(DELAYS.SERVER_INITIAL_WAIT);
    }

    // Get URLs to test
    const urls = configManager.getTestUrls(serverInfo.port);
    console.info('Test URLs configured', { count: urls.length, urls });

    // Run accessibility checks
    console.info('Running accessibility checks...');
    const report = await accessibilityTester.runAxeCheck(urls);

    // Generate and save the report
    console.info('Generating report...');
    await reportGenerator.generateReport(report, urls.length);

    // Display results
    reportGenerator.displayResults(report);

    // Exit with the appropriate code
    const exitCode = reportGenerator.getExitCode(report);
    process.exit(exitCode);
  } catch (error) {
    console.error(
      'Accessibility check failed',
      {},
      error instanceof Error ? error : new Error(String(error)),
    );
    console.error('❌ Accessibility check failed:', error);
    process.exit(1);
  } finally {
    // Clean up server
    console.info('Cleaning up resources...');
    await serverManager.cleanup();
  }
}

// Handle process interruption with structured logging
process.on('SIGINT', () => {
  console.info('Received SIGINT, cleaning up...');
  console.log('\n\u2139\ufe0f Received SIGINT, cleaning up...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.info('Received SIGTERM, cleaning up...');
  console.log('\n\u2139\ufe0f Received SIGTERM, cleaning up...');
  process.exit(0);
});

main().catch((error) => {
  console.error(
    'Unhandled error in main process',
    {},
    error instanceof Error ? error : new Error(String(error)),
  );
  console.error(error);
  process.exit(1);
});
