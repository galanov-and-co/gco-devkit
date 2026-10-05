// The owner's fal key for the paid live cases (from Phase 6): read from the file `AGENT_LIVE_FAL_KEY_FILE` names,
// which holds one `FAL_KEY=` line. Only this line is read; the key is passed in code, never through the environment.
import { readFileSync } from 'node:fs';

export function falKey(): string {
  const file = process.env['AGENT_LIVE_FAL_KEY_FILE'];
  if (file === undefined || file === '')
    throw new Error('AGENT_LIVE_FAL_KEY_FILE is unset: the fal live cases need the key file');
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((candidate) => candidate.startsWith('FAL_KEY='));
  const key = line
    ?.slice('FAL_KEY='.length)
    .trim()
    .replace(/^["']|["']$/g, '');
  if (key === undefined || key === '')
    throw new Error(`no FAL_KEY= line in the file AGENT_LIVE_FAL_KEY_FILE names`);
  return key;
}
