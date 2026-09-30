/**
 * A translate run over the product at argv[2] that hangs on its call number argv[3], printing that call's request
 * items as JSON and then `hanging <n>`, so the test can kill the process during that call; argv[4], when given, is
 * the run's go-ahead caps as JSON; argv[5] `plants` turns the plants quality check on (the seed pool, a fixed random
 * source, and a language identifier that accepts every passage). Run as `node --import tsx`, one process, so SIGKILL
 * reaches the run.
 */
// quality-check: plants
import path from 'node:path';

import { fakeClient } from '../../../src/translate/client.js';
import type { ModelClient } from '../../../src/translate/client.js';
// quality-check: plants
import { acceptedLabels } from '../../../src/translate/lid/index.js';
// quality-check: plants
import { loadPool } from '../../../src/translate/quality/plants.js';
import { translate } from '../../../src/translate/run.js';

import type { Spend } from '../../../src/translate/budget.js';

const [root, hangAt, spend] = process.argv.slice(2) as [string, string, string | undefined];
// quality-check: plants
const check = process.argv[5];
const fake = fakeClient({ keep: ['Nightale'] });
let calls = 0;
function hold<T>(items: readonly unknown[], call: () => Promise<T>): Promise<T> {
  calls += 1;
  if (calls !== Number(hangAt)) return call();
  process.stdout.write(`items ${JSON.stringify(items)}\nhanging ${calls}\n`);
  setInterval(() => undefined, 1000);
  return new Promise<T>(() => undefined);
}
const client: ModelClient = {
  loggedIn: () => fake.loggedIn(),
  translate: (request) => hold(request.items, () => fake.translate(request)),
  review: (request) => hold(request.items, () => fake.review(request)),
};
// quality-check: plants
let state = 1;
// quality-check: plants
/** A fixed sequence in [0, 1) (a linear congruential generator), so the synthetic keys differ and the run repeats. */
const random = (): number => (state = (state * 48271) % 2147483647) / 2147483647;
const cell = { row: 'high-intelligence', model: 'opus', effort: 'high' } as const;
// quality-check: plants
const plants = {
  quality: { plants: { pool: loadPool(path.join(import.meta.dirname, '..', '..', '..', 'drill', 'plants.json')), perLanguage: 3, random } },
  lid: {
    label: (texts: readonly string[], tag: string) => Promise.resolve(texts.map(() => ({ label: acceptedLabels(tag)[0] as string, p: 0.9 }))),
    close: () => Promise.resolve(),
  },
};
await translate(root, {
  client,
  cells: { translator: { ...cell, provider: 'claude' }, reviewer: { ...cell, provider: 'codex', model: 'gpt-5.6-sol' } },
  ...(spend === undefined ? {} : { spend: JSON.parse(spend) as Spend }),
  // quality-check: plants
  ...(check === 'plants' ? plants : {}),
});
process.stdout.write('done\n');
