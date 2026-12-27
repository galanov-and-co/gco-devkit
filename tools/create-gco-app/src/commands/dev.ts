import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import {
  findConsumerRoot,
  resolveConsumerRoot,
  useLocalDeps,
  usePublishedDeps,
} from '../dev/deps.js';
import { SPEC_FILENAME } from '../manifest/find.js';
import { readCheckedManifest, readSpecObject } from '../manifest/read.js';

interface UseLocalDepsCliOptions {
  devkitPath?: string;
  dryRun?: boolean;
  force?: boolean;
}

interface UsePublishedDepsCliOptions {
  dryRun?: boolean;
}

const recordsNothing = (list: unknown): boolean => list === undefined || (Array.isArray(list) && list.length === 0);

/**
 * A root whose manifest records components or databases is checked before it is written to. One with no manifest, or
 * with a manifest that only names the repository (gco-infra, gco-devkit, the portfolio root), has nothing to check.
 */
async function refuseUnexpectedConsumer(root: string): Promise<void> {
  const specPath = path.join(root, SPEC_FILENAME);
  if (!existsSync(specPath)) return;
  const { components, databases } = await readSpecObject(specPath);
  if (recordsNothing(components) && recordsNothing(databases)) return;
  await readCheckedManifest(root);
}

export function registerDev(program: Command): void {
  const dev = program
    .command('dev')
    .description('Development helpers for generated gco projects');

  dev
    .command('use-local-deps')
    .description('Point @galanov-and-co/* dependencies at a local gco-devkit checkout')
    .option('--devkit-path <path>', 'Path to the local gco-devkit checkout')
    .option('--dry-run', 'Print the planned changes without writing pnpm-workspace.yaml')
    .option('--force', 'Replace existing @galanov-and-co/* overrides')
    .action(async (opts: UseLocalDepsCliOptions) => {
      try {
        const consumer = await resolveConsumerRoot(process.cwd());
        await refuseUnexpectedConsumer(consumer.root);
        const devkitPath = opts.devkitPath ?? process.env['GCO_DEVKIT_PATH'];

        if (!devkitPath) {
          throw new Error(
            'Missing devkit path. Pass --devkit-path <path> or set GCO_DEVKIT_PATH.',
          );
        }

        const result = await useLocalDeps({
          consumerRoot: consumer.root,
          devkitRoot: devkitPath,
          dryRun: opts.dryRun ?? false,
          force: opts.force ?? false,
          consumerRootSource: consumer.source,
        });

        const verb = opts.dryRun ? 'Would link' : 'Linked';
        console.log(
          `${verb} ${result.linked.length} @galanov-and-co/* packages to ${result.devkitRoot}.`,
        );
        if (result.uiLibrary) {
          console.log(`${verb} ${result.uiLibrary.name} to ${result.uiLibrary.dir}.`);
        }
        console.log('Run `pnpm install` to materialize the symlinks.');
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  dev
    .command('use-published-deps')
    .description('Remove local @galanov-and-co/* dependency overrides')
    .option('--dry-run', 'Print the planned changes without writing any file')
    .action(async (opts: UsePublishedDepsCliOptions) => {
      try {
        const consumerRoot = await findConsumerRoot(process.cwd());
        await refuseUnexpectedConsumer(consumerRoot);
        const result = await usePublishedDeps({
          consumerRoot,
          dryRun: opts.dryRun ?? false,
        });
        const verb = opts.dryRun ? 'Would unlink' : 'Unlinked';

        console.log(`${verb} ${result.removed.length} packages.`);
        console.log('Run `pnpm install` to restore registry resolution.');
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });
}
