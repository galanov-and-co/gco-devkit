import * as p from '@clack/prompts';
import type { Command } from 'commander';
// TODO(Phase 2): wire up renderTemplate from '../../engine/template.js' here
// to perform actual file scaffolding once the template-copy logic is implemented.

export function registerCreate(program: Command): void {
  program
    .command('create [project-name]')
    .description('Scaffold a new gco project')
    .action(async (projectName: string | undefined) => {
      p.intro('create-gco-app — new project');

      const name =
        projectName ??
        (await p.text({
          message: 'Project name:',
          placeholder: 'my-product',
          validate: (v) => ((v ?? '').trim().length === 0 ? 'Project name is required' : undefined),
        }));

      if (p.isCancel(name)) {
        p.cancel('Cancelled.');
        process.exit(0);
      }

      p.outro(`Ready to scaffold "${String(name)}" — not yet implemented.`);
    });
}
