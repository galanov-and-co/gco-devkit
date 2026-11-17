#!/usr/bin/env node

/**
 * CLI entry point for SEO validation
 *
 * This script runs the SEO validation against the built dist directory
 * and exits with appropriate status codes for CI/CD integration.
 */

import { runSEOValidation } from './seo-validation.ts';
import { colorize } from './seo-validation.ts';

// Error handling for unhandled promise rejections
process.on('unhandledRejection', (error) => {
  console.error(colorize('💥 Unexpected error during SEO validation:', 'red', true), error);
  process.exit(2);
});

// Run SEO validation and handle errors
runSEOValidation()
  .then((summary) => {
    // Exit with appropriate code
    // Only exit with error code if there are critical issues
    // Warnings don't cause build failures
    if (summary.totalIssues > 0) {
      process.exit(1);
    }
    process.exit(0);
  })
  .catch((error) => {
    console.error(colorize('💥 SEO validation failed:', 'red', true), error);
    process.exit(2);
  });
