/**
 * The `.` entry point. Its sources live in `./shared/`, the folder for code that
 * runs everywhere; this file only re-exports them.
 *
 * It stays at `dist/index.js` because older consumers resolve the package root
 * from it: mobile apps scaffolded before gco-devkit#1276 (create-gco-app 8.0.0
 * to 8.2.1, nightale among them) take
 * `path.resolve(require.resolve('@galanov-and-co/i18n'), '../..')` as a Metro
 * watch folder, which is the package root only while `.` sits one directory
 * below it. Keep it there until those apps have migrated (gco-devkit#1277,
 * gco-devkit#194). New scaffolds find the root from `package.json` instead.
 */
export * from './shared/index.js';
