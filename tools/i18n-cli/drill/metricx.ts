/**
 * Arm 3's scorer (phase-12-drill.md "Quality checks"): MetricX-24 Hybrid in QE mode (google-research/metricx,
 * Apache-2.0; an empty reference, the input `source: … candidate: …` as its `predict.py` builds it), run as GlotLID is
 * (phase-3-spikes.md S7, PD-86): a `uv run` child process loaded once and spoken to in JSON lines, its environment
 * under the user cache directory, outside the tool. After loading it prints `{"ready": true, "loadSeconds": …}`, then
 * answers each `{"source": …, "hypothesis": …}` line with `{"score": …}` (0 best, 25 worst); `{"stats": true}` answers
 * the peak resident memory.
 *
 * `pnpm exec tsx drill/metricx.ts probe <segments.jsonl> <out.json> [variant…]` tries each bfloat16 variant in order
 * and keeps the first that loads and scores every segment, recording its load time, peak memory and rate. A variant
 * whose weights alone exceed the host's physical memory is recorded as not attempted: loading it could only page, on a
 * host other work shares.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, totalmem } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** Where the repository (pinned), the Hugging Face cache and the worker live. */
export const HOME = path.join(process.env['XDG_CACHE_HOME'] ?? path.join(homedir(), 'Library', 'Caches'), 'gco-i18n', 'metricx');
export const REPO_COMMIT = 'fc4978eb064670f7cc33e93ea4f52d38396b8ae6';
export const TOKENIZER = 'google/mt5-xl';

/** The bfloat16 checkpoints, largest first, each pinned to the revision read on 2026-10-04. */
export const VARIANTS = {
  xxl: { model: 'google/metricx-24-hybrid-xxl-v2p6-bfloat16', revision: '3d9c6f7fd11b58d3eceeb68ee39fe7d2c761ee20', weightBytes: 25_842_311_855 },
  xl: { model: 'google/metricx-24-hybrid-xl-v2p6-bfloat16', revision: '1aa765b1705d36c85c9fab40e2f7ce1e0ff69705', weightBytes: 7_485_427_457 },
  large: { model: 'google/metricx-24-hybrid-large-v2p6-bfloat16', revision: 'febb720e29a059df2e8af3ffd71dcdc9e0a24910', weightBytes: 2_459_348_101 },
} as const;
export type Variant = keyof typeof VARIANTS;

export const WORKER = [
  'import json, resource, sys, time',
  'import torch, transformers',
  'from metricx24 import models',
  't0 = time.time()',
  'tok = transformers.AutoTokenizer.from_pretrained(sys.argv[1])',
  'model = models.MT5ForRegression.from_pretrained(sys.argv[2], revision=sys.argv[3], torch_dtype=torch.bfloat16)',
  'model.eval()',
  'print(json.dumps({"ready": True, "loadSeconds": time.time() - t0}), flush=True)',
  'for line in sys.stdin:',
  '    req = json.loads(line)',
  '    if req.get("stats"):',
  '        print(json.dumps({"maxRssBytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss}), flush=True)',
  '        continue',
  '    enc = tok("source: " + req["source"] + " candidate: " + req["hypothesis"], max_length=1536, truncation=True)',
  '    ids = torch.tensor([enc["input_ids"][:-1]])',
  '    mask = torch.tensor([enc["attention_mask"][:-1]])',
  '    with torch.no_grad():',
  '        out = model(input_ids=ids, attention_mask=mask)',
  '    print(json.dumps({"score": float(out.predictions.reshape(-1)[0])}), flush=True)',
  '',
].join('\n');

/**
 * `uv run`'s arguments: Python 3.11 and the repository's pinned `transformers` and `sentencepiece`. The repository pins
 * no protobuf; `transformers` 4.30.2 converts mT5's sentencepiece tokenizer through generated `_pb2` modules that
 * protobuf 4 and later refuse ("regenerate your protos"), so it takes 3.20.3, the last release they load under.
 */
export const uvArgs = (worker: string, variant: Variant): string[] => [
  'run', '--no-project', '--python', '3.11',
  '--with', 'torch==2.5.1', '--with', 'transformers==4.30.2', '--with', 'sentencepiece==0.1.99', '--with', 'protobuf==3.20.3', '--with', 'numpy<2',
  'python', worker, TOKENIZER, VARIANTS[variant].model, VARIANTS[variant].revision,
];

export interface Scorer {
  readonly loadSeconds: number;
  score(segments: readonly { readonly source: string; readonly hypothesis: string }[]): Promise<number[]>;
  maxRssBytes(): Promise<number>;
  close(): Promise<void>;
}

/** Starts the worker on `variant`; resolves once it is loaded, rejects when it exits first. */
export async function metricx(variant: Variant): Promise<Scorer> {
  mkdirSync(HOME, { recursive: true });
  const worker = path.join(HOME, 'metricx_worker.py');
  writeFileSync(worker, WORKER);
  const env = { ...process.env, HF_HOME: path.join(HOME, 'hf'), PYTHONPATH: path.join(HOME, 'repo'), TOKENIZERS_PARALLELISM: 'false' };
  const child = spawn('uv', uvArgs(worker, variant), { stdio: ['pipe', 'pipe', 'pipe'], env });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => void (stderr = (stderr + String(chunk)).slice(-20_000)));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async (): Promise<Record<string, unknown>> => {
    for (;;) {
      const line = await lines.next();
      if (line.done === true) throw new Error(`the MetricX worker exited: ${stderr.trim().split('\n').slice(-5).join(' | ')}`);
      if (line.value.startsWith('{')) return JSON.parse(line.value) as Record<string, unknown>;
    }
  };
  const ready = await next();
  if (ready['ready'] !== true) throw new Error('the MetricX worker did not report ready');
  return {
    loadSeconds: Number(ready['loadSeconds']),
    async score(segments) {
      const scores: number[] = [];
      for (const s of segments) {
        child.stdin.write(`${JSON.stringify(s)}\n`);
        scores.push(Number((await next())['score']));
      }
      return scores;
    },
    async maxRssBytes() {
      child.stdin.write(`${JSON.stringify({ stats: true })}\n`);
      return Number((await next())['maxRssBytes']);
    },
    close: () =>
      new Promise((resolve) => {
        child.once('exit', () => resolve());
        child.stdin.end();
      }),
  };
}

/** Whether `variant`'s weights fit in `memory` bytes (the host's physical memory by default). */
export const fits = (variant: Variant, memory: number = totalmem()): boolean => VARIANTS[variant].weightBytes < memory;

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, input, out, ...named] = process.argv.slice(2);
  if (command !== 'probe' || input === undefined || out === undefined) throw new Error('usage: tsx drill/metricx.ts probe <segments.jsonl> <out.json> [variant…]');
  const segments = readFileSync(input, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as { source: string; hypothesis: string });
  const tried: Record<string, unknown>[] = [];
  for (const variant of (named.length > 0 ? named : Object.keys(VARIANTS)) as Variant[]) {
    const startedAt = new Date().toISOString();
    if (!fits(variant)) {
      tried.push({ variant, ...VARIANTS[variant], startedAt, loaded: false, attempted: false, totalMemoryBytes: totalmem(), why: 'its weights exceed physical memory' });
      continue;
    }
    try {
      const scorer = await metricx(variant);
      const t0 = performance.now();
      const scores = await scorer.score(segments);
      const seconds = (performance.now() - t0) / 1000;
      const maxRssBytes = await scorer.maxRssBytes();
      await scorer.close();
      tried.push({ variant, ...VARIANTS[variant], startedAt, loaded: true, loadSeconds: scorer.loadSeconds, scoreSeconds: seconds, segmentsPerSecond: segments.length / seconds, maxRssBytes, scores });
      break;
    } catch (error) {
      tried.push({ variant, ...VARIANTS[variant], startedAt, loaded: false, error: (error as Error).message });
    }
    writeFileSync(out, `${JSON.stringify({ segments: segments.length, tried }, null, 1)}\n`);
  }
  writeFileSync(out, `${JSON.stringify({ segments: segments.length, tried }, null, 1)}\n`);
}
