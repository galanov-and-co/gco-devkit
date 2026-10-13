/**
 * A translate run over the product at argv[2] that hangs on its call number argv[3], printing that call's request
 * items as JSON and then `hanging <n>`, so the test can kill the process during that call; argv[4], when given, is
 * the run's go-ahead caps as JSON. Run as `node --import tsx`, one process, so SIGKILL reaches the run.
 */

import { fakeClient } from '../../../src/translate/client.js';
import type { ModelClient } from '../../../src/translate/client.js';
import { translate } from '../../../src/translate/run.js';

import type { Spend } from '../../../src/translate/budget.js';
import { DEFAULT_ROW } from '../../../src/translate/route.js';

const [root, hangAt, spend] = process.argv.slice(2) as [string, string, string | undefined];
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
const cell = { row: DEFAULT_ROW, model: 'opus', effort: 'high' } as const;
await translate(root, {
  client,
  cells: {
    translator: { ...cell, provider: 'claude' },
    reviewer: { ...cell, provider: 'codex', model: 'gpt-6.1-sol' },
  },
  ...(spend === undefined ? {} : { spend: JSON.parse(spend) as Spend }),
});
process.stdout.write('done\n');
