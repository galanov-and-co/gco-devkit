import type { Command } from 'commander';

export function registerAdd(program: Command): void {
  program
    .command('add <type> <name>')
    .description('Add a component to an existing gco project')
    .action((type: string, name: string) => {
      console.log(`add ${type} ${name} — not yet implemented.`);
    });
}
