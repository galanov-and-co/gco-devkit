import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { models } from '@galanov-and-co/llm';
import { describe, expect, it } from 'vitest';

import { translateCommand, TRANSLATE_USAGE } from '../../../src/cli/translate.js';
import type { TranslateDeps } from '../../../src/cli/translate.js';
import { fakeClient } from '../../../src/translate/client.js';
import type { FakeScript } from '../../../src/translate/client.js';
import { DEFAULT_POOL } from '../../../src/translate/quality/plants.js';
import { fakeLid, KEEP } from '../prompts.js';
import { POOL, seeded, synced } from './setup.js';

const FLAGS = ['--go-ahead', 'owner-2026-09-30.q', '--max-calls', '40', '--max-output-tokens', '100000'];

function deps(script: FakeScript = {}) {
  const client = fakeClient({ keep: KEEP, ...script });
  const out: string[] = [];
  const err: string[] = [];
  const injected: TranslateDeps = {
    client: () => Promise.resolve(client),
    models: (row) => Promise.resolve(models(row as Parameters<typeof models>[0])),
    lid: (languages) => Promise.resolve(fakeLid(languages[0] as string)),
    github: () => ({
      get: () => Promise.resolve([]),
      post: () => Promise.reject(new Error('no issue expected')),
      hasLabel: () => Promise.reject(new Error('no issue expected')),
      board: () => Promise.reject(new Error('no issue expected')),
    }),
    now: () => new Date('2026-09-30T12:00:00Z'),
    out: (text) => void out.push(text),
    err: (text) => void err.push(text),
    pool: () => POOL,
    random: seeded(),
  };
  return { injected, client, out, err };
}

describe('gco-i18n translate --experimental-quality-checks', () => {
  it('refuses an unknown check, --plants-per-language without plants or not a count, and --quality-report without the flag', async () => {
    for (const extra of [
      ['--experimental-quality-checks', 'plants,vibes'],
      ['--experimental-quality-checks', ''],
      ['--experimental-quality-checks', 'error-reports', '--plants-per-language', '2'],
      ['--experimental-quality-checks', 'plants', '--plants-per-language', '0'],
      ['--plants-per-language', '2'],
      ['--quality-report', 'q.jsonl'],
    ]) {
      const { injected, client, err } = deps();
      expect(await translateCommand([...FLAGS, ...extra, '--root', synced()], injected)).toBe(2);
      expect(err.join('')).toBe(TRANSLATE_USAGE);
      expect(client.requests).toEqual([]);
    }
  });

  it('warns on each language whose plants were missed, prints both checks in the summary, writes the report and keeps the exit code', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-quality-'));
    try {
      const report = path.join(dir, 'quality.jsonl');
      const { injected, out, err } = deps();
      const argv = [...FLAGS, '--only', 'gn,uz', '--experimental-quality-checks', 'error-reports,plants', '--plants-per-language', '2', '--quality-report', report];
      expect(await translateCommand([...argv, '--root', synced()], injected)).toBe(0);
      expect(err.join('')).toBe('gco-i18n: warning: gn: the review missed 2 of 2 planted errors (caught 0, missed 2, caught by correction 0)\n');
      const text = out.join('');
      expect(text).toContain('\n  error reports (experimental): score 0.0 per 100 words (0 points over 18 words)\n');
      expect(text).toContain('\n  plants (experimental): this run caught 0, missed 2, caught by correction 0; in total caught 0, missed 2, caught by correction 0\n');
      expect(readFileSync(report, 'utf8').split('\n').filter((l) => l.includes('"type":"plant"'))).toHaveLength(2);
      const plain = deps();
      expect(await translateCommand([...FLAGS, '--only', 'gn,uz', '--root', synced()], plain.injected)).toBe(0);
      expect(plain.out.join('')).not.toContain('experimental');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a language with no scored words prints no score, not an error-free one', async () => {
    const { injected, out } = deps({ review: (item) => ({ key: item.key, result: 'pass' }) });
    await translateCommand([...FLAGS, '--only', 'uz', '--experimental-quality-checks', 'error-reports', '--root', synced()], injected);
    expect(out.join('')).toContain('\n  error reports (experimental): no scored words (0 points); 5 malformed spans or span lists dropped\n');
  });

  it('reads the pool two levels above its module, which in the package is dist/quality/plants.json, where the build copies drill/plants.json', () => {
    expect(path.relative(path.dirname(new URL('../../../src/translate/quality/plants.ts', import.meta.url).pathname), DEFAULT_POOL.pathname)).toBe(path.join('..', '..', 'quality', 'plants.json'));
  });
});
