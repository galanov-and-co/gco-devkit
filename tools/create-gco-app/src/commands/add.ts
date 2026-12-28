import type { Command } from 'commander';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ADD_BINDING_USAGE,
  addBinding,
  addComponent,
  addDatabase,
  addDurableObject,
  addI18n,
  addI18nNotice,
  addSchema,
  assertAddress,
  ensureDockerIgnoreEntries,
  formatUnboundNotice,
  SMOKE_TEST,
  workerRoutesNotice,
} from '../add.js';
import type { ComponentType } from '../add.js';
import { findProjectRoot } from '../manifest/find.js';
import type { DatabaseType } from '../manifest/read.js';
import { describeCatalogChange, describePostgresMigrateCatalogChange } from '../scaffold/project-files/workspace.js';

const COMPONENT_TYPES: ComponentType[] = ['website', 'worker', 'go', 'mobile'];
const DATABASE_TYPES: DatabaseType[] = ['d1', 'postgres'];

/**
 * Printed after every `add` that changes `packages/openapi/config.yaml` (`AddComponentResult.openapiConfigChanged`),
 * whatever the component: that file is the `openapi-codegen-check` hook's glob, and `add` runs neither install nor
 * codegen.
 */
const ADD_CODEGEN_PENDING_NOTICE =
  'This add changed packages/openapi/config.yaml, and its OpenAPI code is not generated yet: run `pnpm install`, ' +
  'then `pnpm openapi:codegen`, before you commit, or the `openapi-codegen-check` hook refuses it.';

/**
 * Printed after every `add` that enrolled a released `node` package (`releaseDepsPending`): `add` runs no install, so
 * its `release-deps.txt` cannot be written yet, and the `Release deps current` check fails without it.
 */
export const ADD_RELEASE_DEPS_PENDING_NOTICE =
  'This add enrolled a released node package, and its release-deps.txt is not written yet: once `pnpm install` ' +
  'has updated the lockfile, run `node scripts/release-deps.mjs` and commit what it writes with the lockfile, or ' +
  'the `Release deps current` check fails the pull request.';

/** Printed after every `add website`: `gco-doctor` (pre-push) refuses the template's placeholders. */
function websiteBrandingNotice(websitePath: string): string {
  return (
    `Replace before the first push, or gco-doctor refuses it:\n` +
    `  ${websitePath}/public/: the logos (logo.svg, logo.png) and the favicons\n` +
    `  ${websitePath}/public/site.webmanifest: the colour, __PLACEHOLDER_THEME_COLOR__\n` +
    `  i18n/en.json: the description, seo.home.description, if it is still the placeholder`
  );
}

/** The languages `gco-i18n translate` writes from English without a model. */
const PSEUDO_LOCALES: readonly string[] = ['en-XA', 'ar-XB'];

/** Printed when a new message is not in every language: only `gco-i18n translate` can write it there. */
function untranslatedNotice(tags: readonly string[]): string {
  const pseudo = tags.filter((tag) => PSEUDO_LOCALES.includes(tag));
  const translated = tags.filter((tag) => !PSEUDO_LOCALES.includes(tag));
  return [
    `The new messages are not in these languages yet: ${tags.join(', ')}. \`gco-i18n check\` fails until you run:`,
    ...(pseudo.length === 0 ? [] : ['  pnpm exec gco-i18n translate --max-calls 0']),
    ...(translated.length === 0
      ? []
      : [
          `  pnpm exec gco-i18n translate --go-ahead <id> --max-calls <n> --max-output-tokens <n> --only ${translated.join(',')}`,
        ]),
  ].join('\n');
}

const WORKFLOWS_DIR = path.join('.github', 'workflows');

/** The text of each workflow file of the project the command runs in, by name; empty outside a project. */
async function workflowTexts(): Promise<Map<string, string>> {
  const root = await findProjectRoot(process.cwd()).catch(() => undefined);
  const dir = path.join(root ?? '', WORKFLOWS_DIR);
  if (root === undefined || !existsSync(dir)) return new Map();
  const files = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(files.map(({ name }) => [name, readFileSync(path.join(dir, name), 'utf8')]));
}

/** Names each workflow file that differs from `before`: `add` writes them whole, over an edit of the product's too. */
async function warnOfRewrittenWorkflows(before: ReadonlyMap<string, string>): Promise<void> {
  const after = await workflowTexts();
  const rewritten = [...before].filter(([name, text]) => after.has(name) && after.get(name) !== text);
  if (rewritten.length === 0) return;
  console.warn(`\nRewrote these workflow files from the template. Read their diff: an edit of your own in the generated part is gone.`);
  for (const [name] of rewritten.sort()) console.warn(`  ${path.posix.join('.github/workflows', name)}`);
}

/** Each verb's most positional arguments, and its usage line. */
const USAGE: Readonly<Record<string, { max: number; text: string }>> = {
  binding: { max: 4, text: ADD_BINDING_USAGE },
  database: { max: 2, text: 'add database <d1|postgres> <name>' },
  'durable-object': { max: 1, text: 'add durable-object <host> [--class <Class>]' },
  i18n: { max: 1, text: 'add i18n <worker>' },
  schema: { max: 2, text: 'add schema <dbName> <schemaName> [--type d1|postgres]' },
};

/** The verbs that add a component serving an API, and so take `--area` or `--internal`. */
const BACKEND_VERBS: readonly string[] = ['worker', 'go'];

/** Writes the root `.dockerignore` entries the project lacks (`ensureDockerIgnoreEntries`) and prints each. */
async function writeDockerIgnoreEntries(projectRoot: string): Promise<void> {
  for (const entry of await ensureDockerIgnoreEntries(projectRoot)) console.log(`  .dockerignore: added ${entry}`);
}

/** The `add` options, each for the verbs its own check names. */
interface AddOptions {
  type?: string;
  i18n?: boolean;
  class?: string;
  domain?: string;
  area?: string;
  internal?: true;
}

/** Printed when `add` found the new component's spec already written: what it left alone, and what is left to do. */
export function keptSpecNotice(component: { type: string; path: string }, spec: string): string {
  return (
    `${spec} was there already, so it is left as you wrote it. ${component.path} holds the scaffold's example routes: ` +
    `after \`pnpm openapi:codegen\`, ` +
    (component.type === 'go'
      ? 'it compiles once its handlers match the spec, and `modules/greeting` goes with the example route.'
      : 'serve the spec\'s operations in it, and delete `src/greeting` with the example route.')
  );
}

export function registerAdd(program: Command): void {
  program
    .command('add <verb> <args...>')
    .description(
      'Add a component, database, schema, binding, Durable Object class, or a worker\'s i18n to an existing project',
    )
    .option('--type <d1|postgres>', 'add schema: the database type, when a D1 and a Postgres database share the name')
    .option('--i18n', 'add worker: give the worker the i18n part, for one that shows people text')
    .option('--class <Class>', 'add durable-object: the class to add to the host')
    .option('--domain <host>', 'add website: serve the website at the root of this host of its own')
    .option('--area <area>', 'add worker|go: serve the API at /api/<area>: user, or user/session for a nested area')
    .option('--internal', 'add worker|go: give the component no public address')
    .action(async (verb: string, args: string[], options: AddOptions) => {
      const [arg1, arg2] = args as [string, string | undefined];
      const workflows = await workflowTexts();
      if ((options.area !== undefined || options.internal === true) && !BACKEND_VERBS.includes(verb)) {
        console.error('--area and --internal apply to add worker and add go alone: only they add an API');
        process.exit(1);
      }
      if (options.domain !== undefined && verb !== 'website') {
        console.error('--domain applies to add website alone: add website <name> --domain <host>');
        process.exit(1);
      }
      if (options.class !== undefined && verb !== 'durable-object') {
        console.error('--class applies to add durable-object alone: add durable-object <host> [--class <Class>]');
        process.exit(1);
      }
      if (options.i18n === true && verb !== 'worker') {
        console.error(
          '--i18n applies to add worker alone: only a worker takes it; add i18n <worker> gives it to a worker that exists',
        );
        process.exit(1);
      }
      if (options.type !== undefined && verb !== 'schema') {
        console.error(`--type applies to add schema alone: add schema <dbName> <schemaName> [--type d1|postgres]`);
        process.exit(1);
      }
      if (options.type !== undefined && !DATABASE_TYPES.includes(options.type as DatabaseType)) {
        console.error(`--type takes d1 or postgres, not "${options.type}"`);
        process.exit(1);
      }
      const usage = USAGE[verb] ?? (COMPONENT_TYPES.includes(verb as ComponentType) ? { max: 1, text: BACKEND_VERBS.includes(verb) ? `add ${verb} <name> --area <area> | --internal` : `add ${verb} <name>` } : undefined);
      if (usage !== undefined && args.length > usage.max) {
        console.error(`Usage: ${usage.text}`);
        process.exit(1);
      }
      if (verb === 'binding') {
        if (args.length < 2) {
          console.error(`Usage: ${USAGE['binding']!.text}`);
          process.exit(1);
        }
        // A worker names its binding's kind (`api d1 audit`), and a Durable Object's class after its host
        // (`api durable-object tenant Tenant`); a Go service names its Postgres database alone (`svc core`).
        const target =
          args.length === 4
            ? { kind: args[1]!, to: args[2]!, class: args[3]! }
            : args.length === 3
              ? { kind: args[1]!, to: args[2]! }
              : { to: args[1]! };

        try {
          const result = await addBinding(arg1, target);
          console.log(
            `\nBound ${result.component.type}/${result.component.name} → ${result.bound} in ${result.projectRoot}`,
          );
          for (const change of result.catalogChanges) console.log(`  ${describeCatalogChange(change)}`);
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (verb === 'durable-object') {
        try {
          const result = await addDurableObject(arg1, options.class === undefined ? {} : { className: options.class });
          const classes = result.host.classes ?? [];
          if (result.created) {
            console.log(`\nAdded host ${result.host.name} with class ${classes.join(', ')} to ${result.projectRoot}`);
            console.log(`  Component path: ${result.host.path}`);
            console.log(`  Scaffolded ${result.writtenFiles.length} files`);
          } else if (result.addedClass !== undefined) {
            console.log(`\nAdded class ${result.addedClass} to host ${result.host.name} in ${result.projectRoot}`);
          } else {
            const listed = classes.length === 0 ? 'no class' : classes.join(', ');
            console.log(`\nRe-rendered host ${result.host.name} from its classes (${listed}) in ${result.projectRoot}`);
          }
          if (!result.created) for (const file of result.writtenFiles) console.log(`  ${file}`);
          for (const file of result.keptFiles) console.log(`  kept ${file}: already on disk, now the class's module`);
          for (const change of result.catalogChanges) console.log(`  ${describeCatalogChange(change)}`);
          if (result.releaseDepsPending) console.warn(`\n${ADD_RELEASE_DEPS_PENDING_NOTICE}`);
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (verb === 'i18n') {
        try {
          const result = await addI18n(arg1);
          console.log(`\n${addI18nNotice(result)}`);
          for (const change of result.catalogChanges) console.log(`  ${describeCatalogChange(change)}`);
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (verb === 'database') {
        // arg1 = d1|postgres, arg2 = db name
        if (!DATABASE_TYPES.includes(arg1 as DatabaseType) || !arg2) {
          console.error(`Usage: add database <d1|postgres> <name>`);
          process.exit(1);
        }

        try {
          const result = await addDatabase(arg1 as DatabaseType, arg2);

          console.log(`\nAdded database ${arg1}/${arg2} to ${result.projectRoot}`);
          console.log(`  Resource path: ${result.db.path}`);
          for (const change of result.catalogChanges) console.log(`  ${describeCatalogChange(change)}`);

          if (result.scaffoldedFiles.length > 0) {
            console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
          }
          if (result.releaseDepsPending) console.warn(`\n${ADD_RELEASE_DEPS_PENDING_NOTICE}`);
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (verb === 'schema') {
        // arg1 = dbName, arg2 = schemaName
        if (!arg2) {
          console.error(`Usage: add schema <dbName> <schemaName> [--type d1|postgres]`);
          process.exit(1);
        }

        try {
          const result = await addSchema(
            arg1,
            arg2,
            options.type === undefined ? {} : { type: options.type as DatabaseType },
          );

          console.log(`\nAdded schema "${arg2}" to database "${arg1}" in ${result.projectRoot}`);
          console.log(`  Schema path: ${result.db.path}/${result.schemaName}`);
          if (result.catalogChange) {
            console.log(`  ${describePostgresMigrateCatalogChange(result.catalogChange)}`);
          }
          if (result.tablesStale) {
            console.log(
              `  ${result.db.path}/tables.ts is stale: run \`pnpm --filter @postgres/${result.db.name} db:generate\``,
            );
          }

          if (result.scaffoldedFiles.length > 0) {
            console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
          }
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (COMPONENT_TYPES.includes(verb as ComponentType)) {
        // verb is the component type, arg1 = name
        try {
          assertAddress(verb as ComponentType, arg1, options);
          const result = await addComponent(verb as ComponentType, arg1, {
            ...(options.area === undefined ? {} : { area: options.area }),
            ...(options.internal === true ? { internal: true } : {}),
            ...(options.i18n === true ? { i18n: true } : {}),
            ...(options.domain === undefined ? {} : { domain: options.domain }),
          });

          console.log(`\nAdded ${verb}/${arg1} to ${result.projectRoot}`);
          console.log(`  Component path: ${result.component.path}`);
          for (const change of result.catalogChanges) console.log(`  ${describeCatalogChange(change)}`);

          if (result.scaffoldedFiles.length > 0) {
            console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
          }

          if (result.workflowFiles.length > 0) {
            console.log(`  Updated ${result.workflowFiles.length} workflow(s)`);
          }
          const { keys: messages, untranslated } = result.addedMessages ?? { keys: [], untranslated: [] };
          if (messages.length > 0) {
            console.log(`  i18n/: added the messages the website uses, with the translations it has: ${messages.join(', ')}`);
          }
          if (untranslated.length > 0) console.warn(`\n${untranslatedNotice(untranslated)}`);
          if (result.readmeParagraphAdded) {
            console.log(`  README.md: added the paragraph on the ${verb}'s language UI, under "Languages"`);
          }

          if (result.smokeTest === 'updated') {
            console.log(`  ${SMOKE_TEST}: updated for the new ${verb}`);
          }
          if (result.smokeTest === 'kept') {
            console.warn(
              `\nLeft as it is, since you had edited it: bring it up to date with the new ${verb} by hand.\n  ${SMOKE_TEST}`,
            );
          }

          if (result.keptSpec !== undefined) console.warn(`\n${keptSpecNotice(result.component, result.keptSpec)}`);

          // The websites and mobile apps list the project's public APIs, and this
          // add brought one. Name the files, as for the website re-render below:
          // a live app may have edited them.
          if (result.rewiredFiles.length > 0) {
            console.warn(`\nRe-rendered the files that list the project's public APIs:`);
            for (const file of result.rewiredFiles) {
              console.warn(`  ${file}`);
            }
            console.warn(`Review those files if you had edited any by hand.`);
          }

          if (result.keptDevProxies.length > 0) {
            console.warn(`\nLeft as they are, since you had edited them: add the new API's prefix to each by hand.`);
            for (const file of result.keptDevProxies) {
              console.warn(`  ${file}`);
            }
          }

          if (result.openapiConfigChanged) {
            console.warn(`\n${ADD_CODEGEN_PENDING_NOTICE}`);
          }
          if (result.releaseDepsPending) {
            console.warn(`\n${ADD_RELEASE_DEPS_PENDING_NOTICE}`);
          }

          // The project's domain went from one website to two, so the existing
          // website moved off the domain root onto its own path prefix. Name
          // the rewritten files — they are generated, but `astro.config.ts` in
          // a live project may carry hand edits.
          if (result.rebasedFiles.length > 0) {
            console.warn(
              `\nThe project's domain now has more than one website, so each one there ` +
                `serves from its own path prefix instead of the domain root.\n` +
                `Re-rendered in the existing website(s):`,
            );
            for (const file of result.rebasedFiles) {
              console.warn(`  ${file}`);
            }

            console.warn(
              `Review those files if you had edited any by hand, then rebuild: ` +
                `every page URL moved.`,
            );

            // The old build output is deleted, not left for `pnpm build` to
            // clean: Astro only cleans the NEW outDir, so a root-base `dist/`
            // survives the rebuild and gets deployed at `/`. Say so — a
            // deletion the user did not ask for must not be silent. Printed
            // AFTER the review sentence so that sentence's referent stays the
            // re-rendered list directly above it.
            if (result.removedBuildOutput.length > 0) {
              console.warn(
                `\nAlso deleted the build output they emitted under the old ` +
                  `base (regenerated by \`pnpm build\`):`,
              );
              for (const dir of result.removedBuildOutput) {
                console.warn(`  ${dir}/`);
              }
            }

            if (result.removedFiles.length > 0) {
              console.warn(
                `\nAlso deleted, unedited: with several websites the build ` +
                  `writes the staging noindex rule instead:`,
              );
              for (const file of result.removedFiles) {
                console.warn(`  ${file}`);
              }
            }
          }

          // A website on a host of its own serves at its root, so this can be
          // due without a re-render.
          if (result.staleAfterRebase.length > 0) {
            console.warn(
              `\nUpdate by hand — these are yours to own, so they were left ` +
                `untouched, but they target a URL a website does not serve at:`,
            );
            for (const file of result.staleAfterRebase) {
              console.warn(`  ${file}`);
            }
          }

          // The website's own host reaches the project's HTTP Workers only once they are routed there too.
          if (result.workerRoutesToAdd.length > 0) {
            console.warn(`\n${workerRoutesNotice(result.component, result.workerRoutesToAdd)}`);
          }

          // Warn when this worker/go was left unbound by an ambiguous
          // DB spec. The README is not rewritten on `add` — it documents the
          // create-time stack; this CLI notice is the discoverability signal.
          if (result.ambiguouslyUnbound) {
            const notice = formatUnboundNotice([result.ambiguouslyUnbound]);
            console.warn(`\n${notice.join('\n')}`);
          }

          // An owner-written release-please `extra-label` lacking `bot` is kept as
          // written; say what it costs, once, on every `add` until it is fixed.
          if (result.releaseLabelWarning) {
            console.warn(`\n${result.releaseLabelWarning}`);
          }
          if (verb === 'website') console.warn(`\n${websiteBrandingNotice(result.component.path)}`);
          await writeDockerIgnoreEntries(result.projectRoot);
          await warnOfRewrittenWorkflows(workflows);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else {
        console.error(
          `Unknown: "${verb}". Valid: ${COMPONENT_TYPES.join('|')} | database | schema | binding | durable-object | i18n`,
        );
        process.exit(1);
      }
    });
}
