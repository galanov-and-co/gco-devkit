import type { Command } from 'commander';
import { updateScaffold } from '../update.js';

export function registerUpdate(program: Command): void {
  program
    .command('update')
    .description('Update scaffold to a newer generator version')
    .action(async () => {
      try {
        await updateScaffold();
      } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });
}
