/**
 * A stand-in for `dist/cli.js` that the drill runner's cap test spawns through `drill/run.ts`: `gco-i18n translate` on
 * its own command path, with the fake model client in place of the real one. It calls no model and sends no request,
 * and prints on stderr how many requests the fake answered.
 */
import { translateCommand } from '../../src/cli/translate.js';
import type { TranslateDeps } from '../../src/cli/translate.js';
import { fakeClient } from '../../src/translate/client.js';
import { rowCells } from '../../src/translate/route.js';

const [command, ...argv] = process.argv.slice(2);
if (command !== 'translate') throw new Error(`the stand-in runs translate only, not ${String(command)}`);

const client = fakeClient({ keep: ['Nightale'] });
const never = (what: string) => (): never => {
  throw new Error(`the stand-in has no ${what}`);
};
const deps: TranslateDeps = {
  ready: () => Promise.resolve(undefined),
  client: () => Promise.resolve(client),
  models: (row) => rowCells(row),
  lid: never('language identifier'),
  github: never('GitHub'),
  now: () => new Date('2026-10-06T00:00:00Z'),
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
};

process.exitCode = await translateCommand(argv, deps);
process.stderr.write(`fake client: ${String(client.requests.length)} requests\n`);
