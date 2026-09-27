/**
 * The `.` entry point. Its sources live in `./shared/`, the folder for code that
 * runs everywhere; this file only re-exports them.
 *
 * It stays at `dist/index.js` because consumers resolve the package root from
 * it: the scaffolded mobile `metro.config.js` takes
 * `path.resolve(require.resolve('@galanov-and-co/i18n'), '../..')` as a watch
 * folder, which is the package root only while `.` sits one directory below it.
 */
export * from './shared/index.js';
