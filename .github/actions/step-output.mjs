/**
 * The one way a script of these actions writes its step outputs. Node built-ins only, so it needs no install.
 *
 * Each output gets a line of its own. A program that ran in the same step has the file too (a project's hook, `npx`)
 * and may have ended its last line without a newline: an output added there would become part of that line's value,
 * and `require-result.sh` would fail a step whose work was done.
 */
import { appendFileSync, readFileSync, statSync } from 'node:fs';

/** Appends `values` to `env.GITHUB_OUTPUT`; without one (a run by hand) it writes nothing. */
export function writeOutputs(values, env = process.env) {
  const file = env.GITHUB_OUTPUT;
  if (!file) return;
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}\n`);
  appendFileSync(file, `${endsInsideLine(file) ? '\n' : ''}${lines.join('')}`);
}

/** Only a regular file is read: by hand, the output may be a terminal. */
function endsInsideLine(file) {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() === true && stat.size > 0 && !readFileSync(file, 'utf8').endsWith('\n');
}
