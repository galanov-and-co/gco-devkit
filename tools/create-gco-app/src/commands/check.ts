import type { Command } from 'commander';
import { findProjectRoot } from '../manifest/find.js';
import { readManifest } from '../manifest/read.js';
import { checkProject, formatResults } from '../check.js';

export function registerCheck(program: Command): void {
  program
    .command('check [project-root]')
    .description('Scan a generated project for placeholder config values, assets, and SEO markers')
    .option('--component <path>', 'Check a single component by path (relative to project root)')
    .action(async (projectRootArg: string | undefined, opts: { component?: string }) => {
      const startDir = projectRootArg ?? process.cwd();

      let projectRoot: string;
      try {
        projectRoot = await findProjectRoot(startDir);
      } catch {
        console.error(
          'Error: could not find a .gco.spec.json manifest. Run `create-gco-app check` from inside a generated project.',
        );
        process.exit(1);
      }

      let manifest;
      try {
        manifest = await readManifest(projectRoot);
      } catch (err) {
        console.error(`Error reading project manifest: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }

      // Filter to a single component if --component flag is set
      if (opts.component) {
        const filtered = manifest.spec.components.filter((c) => c.path === opts.component);
        if (filtered.length === 0) {
          console.error(`Error: no component found at path "${opts.component}". Available: ${manifest.spec.components.map((c) => c.path).join(', ')}`);
          process.exit(1);
        }
        manifest = { ...manifest, spec: { ...manifest.spec, components: filtered } };
      }

      const resultsByComponent = await checkProject(projectRoot, manifest);
      const { output, hasIssues } = formatResults(manifest.name, resultsByComponent);

      console.log(output);
      process.exit(hasIssues ? 1 : 0);
    });
}
