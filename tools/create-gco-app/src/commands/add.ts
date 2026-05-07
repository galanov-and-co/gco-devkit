import type { Command } from 'commander';
import { addComponent } from '../add.js';
import type { ComponentType } from '../add.js';

const VALID_TYPES: ComponentType[] = ['frontend', 'worker', 'backend', 'd1'];

export function registerAdd(program: Command): void {
  program
    .command('add <type> <name>')
    .description('Add a component to an existing gco project')
    .action(async (type: string, name: string) => {
      if (!VALID_TYPES.includes(type as ComponentType)) {
        console.error(
          `Error: invalid component type "${type}". Valid types: ${VALID_TYPES.join(', ')}`,
        );
        process.exit(1);
      }

      try {
        const result = await addComponent(type as ComponentType, name);

        console.log(`\nAdded ${type}/${name} to ${result.projectRoot}`);
        console.log(`  Component path: ${result.component.path}`);

        if (result.scaffoldedFiles.length > 0) {
          console.log(`  Scaffolded ${result.scaffoldedFiles.length} files`);
        }

        if (result.workflowFiles.length > 0) {
          console.log(`  Added ${result.workflowFiles.length} CI workflow(s)`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`Error: ${message}`);
        process.exit(1);
      }
    });
}
