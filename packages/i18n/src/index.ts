/**
 * The `.` entry point. Its sources live in `./shared/`, the folder for code that
 * runs everywhere; this file only re-exports them.
 *
 * `.` stays at `dist/index.js`: mobile Metro configs from before gco-devkit#1276
 * may compute their watch root from it (gco-devkit#1277, nightale#416).
 */
export * from './shared/index.js';
