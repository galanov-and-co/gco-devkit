import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Command } from 'commander';

const SUPPORTED_SHELLS = ['bash', 'zsh'] as const;
type Shell = (typeof SUPPORTED_SHELLS)[number];

export function registerCompletion(program: Command): void {
  program
    .command('completion <shell>')
    .description(`Print the shell completion script (${SUPPORTED_SHELLS.join(' | ')})`)
    .action(async (shell: string) => {
      if (!isSupportedShell(shell)) {
        console.error(
          `Unsupported shell: "${shell}". Supported: ${SUPPORTED_SHELLS.join(', ')}.`,
        );
        process.exit(1);
      }

      const stubPath = path.join(
        import.meta.dirname,
        'completion-scripts',
        `${shell}.sh`,
      );
      const script = await readFile(stubPath, 'utf-8');
      process.stdout.write(script);
    });
}

function isSupportedShell(s: string): s is Shell {
  return (SUPPORTED_SHELLS as readonly string[]).includes(s);
}
