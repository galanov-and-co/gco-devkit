import type { Command } from 'commander';

export function registerUpdate(program: Command): void {
  program
    .command('update')
    .description('Update scaffold to a newer generator version')
    .action(() => {
      console.log('update — not yet implemented.');
    });
}
