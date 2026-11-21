/**
 * The parser's own module, typed by the package's root types. `cron-parser`'s root module also loads its crontab-file
 * parser, which requires `fs` and `fs/promises`; a Worker's bundler that ignores the package's `browser` map turns
 * those into imports of Node built-ins at the top of the Worker. Importing the parser's module alone keeps them out,
 * and test/boundary/ fails if any comes back.
 */
declare module 'cron-parser/dist/CronExpressionParser.js' {
  export { CronExpressionParser } from 'cron-parser';
}
