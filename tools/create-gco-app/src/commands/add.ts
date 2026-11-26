import type { Command } from 'commander';
import {
  addBinding,
  addComponent,
  addDatabase,
  addI18n,
  addSchema,
  formatUnboundNotice,
} from '../add.js';
import type { ComponentType } from '../add.js';
import type { DatabaseType } from '../manifest/read.js';
import { describePostgresMigrateCatalogChange } from '../scaffold/project-files/workspace.js';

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

/** Each verb's most positional arguments, and its usage line. */
const USAGE: Readonly<Record<string, { max: number; text: string }>> = {
  binding: { max: 3, text: 'add binding <worker> d1 <dbName> | add binding <goService> <postgresDbName>' },
  database: { max: 2, text: 'add database <d1|postgres> <name>' },
  i18n: { max: 1, text: 'add i18n <worker>' },
  schema: { max: 2, text: 'add schema <dbName> <schemaName> [--type d1|postgres]' },
};

export function registerAdd(program: Command): void {
  program
    .command('add <verb> <args...>')
    .description('Add a component, database, schema, binding, or a worker\'s i18n to an existing project')
    .option('--type <d1|postgres>', 'add schema: the database type, when a D1 and a Postgres database share the name')
    .option('--i18n', 'add worker: give the worker the i18n part, for one that shows people text')
    .action(async (verb: string, args: string[], options: { type?: string; i18n?: boolean }) => {
      const [arg1, arg2] = args as [string, string | undefined];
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
      const usage = USAGE[verb] ?? (COMPONENT_TYPES.includes(verb as ComponentType) ? { max: 1, text: `add ${verb} <name>` } : undefined);
      if (usage !== undefined && args.length > usage.max) {
        console.error(`Usage: ${usage.text}`);
        process.exit(1);
      }
      if (verb === 'binding') {
        if (args.length < 2) {
          console.error(`Usage: ${USAGE['binding']!.text}`);
          process.exit(1);
        }
        // A worker names its binding's kind (`api d1 audit`); a Go service its Postgres database alone (`svc core`).
        const target = args.length === 3 ? { kind: args[1]!, to: args[2]! } : { to: args[1]! };

        try {
          const result = await addBinding(arg1, target);
          console.log(
            `\nBound ${result.component.type}/${result.component.name} → ${result.db.type}/${result.db.name} in ${result.projectRoot}`,
          );
          if (result.catalogChange) {
            console.log(`  ${describePostgresMigrateCatalogChange(result.catalogChange)}`);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (verb === 'i18n') {
        try {
          const result = await addI18n(arg1);
          console.log(
            result.changed
              ? `\nGave worker/${result.component.name} the i18n part in ${result.projectRoot}; run \`pnpm install\` for its packages.`
              : `\nworker/${result.component.name} already has the i18n part: nothing changed. If the sync that ` +
                `gave it the part failed, run \`pnpm i18n:sync\` in ${result.component.path}.`,
          );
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
          if (result.catalogChange) {
            console.log(`  ${describePostgresMigrateCatalogChange(result.catalogChange)}`);
          }

          if (result.scaffoldedFiles.length > 0) {
            console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
          }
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
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else if (COMPONENT_TYPES.includes(verb as ComponentType)) {
        // verb is the component type, arg1 = name
        try {
          const result =
            options.i18n === true
              ? await addComponent(verb as ComponentType, arg1, { i18n: true })
              : await addComponent(verb as ComponentType, arg1);

          console.log(`\nAdded ${verb}/${arg1} to ${result.projectRoot}`);
          console.log(`  Component path: ${result.component.path}`);
          if (result.catalogChange) {
            console.log(`  ${describePostgresMigrateCatalogChange(result.catalogChange)}`);
          }

          if (result.scaffoldedFiles.length > 0) {
            console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
          }

          if (result.workflowFiles.length > 0) {
            console.log(`  Updated ${result.workflowFiles.length} workflow(s)`);
          }

          // The project just gained its first Go service or Worker, so every
          // existing mobile app's API-client list was rewritten. Name the files,
          // as for the website re-render below: a live app may have edited them.
          if (result.rewiredFiles.length > 0) {
            console.warn(`\nRe-rendered the mobile API clients list:`);
            for (const file of result.rewiredFiles) {
              console.warn(`  ${file}`);
            }
            console.warn(`Review those files if you had edited any by hand.`);
          }

          if (result.openapiConfigChanged) {
            console.warn(`\n${ADD_CODEGEN_PENDING_NOTICE}`);
          }

          // The project just went from one website to two, so the existing
          // website moved off the domain root onto its own path prefix. Name
          // the rewritten files — they are generated, but `astro.config.ts` in
          // a live project may carry hand edits.
          if (result.rebasedFiles.length > 0) {
            console.warn(
              `\nThis project now has more than one website, so each one serves ` +
                `from its own path prefix instead of the domain root.\n` +
                `Re-rendered in the existing website(s):`,
            );
            for (const file of result.rebasedFiles) {
              console.warn(`  ${file}`);
            }

            console.warn(
              `Review those files if you had edited any by hand, then rebuild ` +
                `and refresh VRT baselines (\`pnpm vrt:update\`) — every page ` +
                `URL moved.`,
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

            if (result.staleAfterRebase.length > 0) {
              console.warn(
                `\nUpdate by hand — these are yours to own, so they were left ` +
                  `untouched, but the URL they target has moved:`,
              );
              for (const file of result.staleAfterRebase) {
                console.warn(`  ${file}`);
              }
            }
          }

          // F15: warn when this worker/go was left unbound by an ambiguous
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
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          console.error(`Error: ${message}`);
          process.exit(1);
        }
      } else {
        console.error(
          `Unknown: "${verb}". Valid: ${COMPONENT_TYPES.join('|')} | database | schema | binding | i18n`,
        );
        process.exit(1);
      }
    });
}
