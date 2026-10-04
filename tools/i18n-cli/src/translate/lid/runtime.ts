/**
 * The GlotLID runtime (phase-3-spikes.md S7): the fastText Python binding in a `uv run` child process, loaded once per
 * run and spoken to in JSON lines: after loading it prints `{"ready": true}`, then answers each `{"text": …}` line
 * with `{"label": …, "p": …}`, the top label without fastText's `__label__` prefix.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import type { LanguageId, Label } from './index.js';

export const WORKER = [
  'import json, sys',
  'import fasttext',
  'm = fasttext.load_model(sys.argv[1])',
  'print(json.dumps({"ready": True}), flush=True)',
  'for line in sys.stdin:',
  '    text = json.loads(line)["text"].replace("\\n", " ")',
  '    labels, probs = m.predict(text, k=1)',
  '    print(json.dumps({"label": labels[0].replace("__label__", "", 1), "p": float(probs[0])}), flush=True)',
  '',
].join('\n');

/** `uv run`'s arguments for the worker at `worker` on the model at `model`: S7's pinned runtime. */
export const uvArgs = (worker: string, model: string): string[] => [
  'run', '--no-project', '--python', '3.12', '--with', 'fasttext-wheel==0.9.2', '--with', 'numpy<2', 'python', worker, model,
];

/** Starts the worker on `model`; resolves once the model is loaded. `close` stops it and removes its script. */
export async function glotlid(model: string): Promise<LanguageId> {
  const dir = mkdtempSync(path.join(tmpdir(), 'gco-i18n-lid-'));
  const worker = path.join(dir, 'lid_worker.py');
  writeFileSync(worker, WORKER);
  const child = spawn('uv', uvArgs(worker, model), { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => void (stderr += String(chunk)));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async (): Promise<Record<string, unknown>> => {
    const line = await lines.next();
    if (line.done === true) throw new Error(`the GlotLID worker exited: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
    return JSON.parse(line.value) as Record<string, unknown>;
  };
  if ((await next())['ready'] !== true) throw new Error('the GlotLID worker did not report ready');
  return {
    async label(texts: readonly string[]): Promise<Label[]> {
      const labels: Label[] = [];
      for (const text of texts) {
        child.stdin.write(`${JSON.stringify({ text })}\n`);
        const answer = await next();
        labels.push({ label: String(answer['label']), p: Number(answer['p']) });
      }
      return labels;
    },
    close(): Promise<void> {
      return new Promise((resolve) => {
        child.once('exit', () => {
          rmSync(dir, { recursive: true, force: true });
          resolve();
        });
        child.stdin.end();
      });
    },
  };
}
