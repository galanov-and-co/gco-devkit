#!/usr/bin/env node

// CLI wrapper for license-check
// Exit codes: 0 = success, 1 = warnings found, 2 = configuration/execution error

import { runLicenseCheck } from './index.js';

runLicenseCheck().catch((error) => {
  console.error('💥 Unexpected error during license check:', error);
  process.exit(2);
});
