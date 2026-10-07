/**
 * The drill runner (phase-12-drill.md "Expected spend"): runs `gco-i18n translate` in a drill product under one owner
 * go-ahead, passing its flags through. A go-ahead's caps are cumulative over every lock it spends in (each row of a run
 * has its own product), so the runner passes `translate` what is left: the go-ahead's caps less the calls and output
 * tokens the other locks' ledgers hold for the id. It logs the run's start, the routing line, each call reserved and
 * the overrun marker (1.2×, logged, never a stop: plan.md Execution Setup rule 4, PD-49), and it stops the run when the
 * routing line is not cross-provider on both rows (PD-95, PD-96); under `--cross-model` (PD-129: Claude only), when a
 * row's translating model also reviews. After the run it reads the same rule back from the lock: each reviewed entry's
 * review cell must differ from its translator's (in provider, or under `--cross-model` in provider and model), and a
 * run with any that do not is logged (`self-reviews`) and exits 1. It exits with the run's own code when that is not 0.
 *
 * `pnpm exec tsx drill/run.ts --root <product> --cli <dist/cli.js> --go-ahead <id> --caps <calls>,<tokens>
 * --marker <calls>,<tokens> --events <file> [--spent <lock>]… [--cross-model] -- <translate flags>`
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { parseLock } from '../src/lock/format.js';
import type { Lock } from '../src/lock/format.js';
import type { Ledger } from '../src/translate/budget.js';

/** The calls and output tokens `lockFile`'s ledger holds for `id`; zero when the file or the id is absent. */
export function spentIn(lockFile: string, id: string): { calls: number; outputTokens: number } {
  if (!existsSync(lockFile)) return { calls: 0, outputTokens: 0 };
  const ledger = parseLock(readFileSync(lockFile, 'utf8'), lockFile).ledger[id] as Ledger | undefined;
  return { calls: ledger?.calls ?? 0, outputTokens: ledger?.outputTokens ?? 0 };
}

/** What is left of `caps` after `spent`. */
export const remaining = (caps: { calls: number; outputTokens: number }, spent: readonly { calls: number; outputTokens: number }[]): { calls: number; outputTokens: number } => ({
  calls: caps.calls - spent.reduce((n, s) => n + s.calls, 0),
  outputTokens: caps.outputTokens - spent.reduce((n, s) => n + s.outputTokens, 0),
});

/** The routing event for `line`: each row's translating and reviewing cell, and whether the run may go on. */
export function routingCheck(line: string, crossModel: boolean): { pairs: string[][]; crossProvider: boolean; crossModel: boolean; ok: boolean } {
  const cells = [...line.matchAll(/: (\w+) (\S+) translates, (\w+) (\S+) reviews/g)];
  const pairs = cells.map((m) => [m[1] as string, m[3] as string]);
  const crossProvider = pairs.length >= 1 && pairs.every(([t, r]) => t !== r);
  const models = cells.length >= 1 && cells.every((m) => `${m[1]} ${m[2]}` !== `${m[3]} ${m[4]}`);
  return { pairs, crossProvider, crossModel: models, ok: crossModel ? models : crossProvider };
}

/** The lock's reviewed entries whose review ran on the translator's provider, or under `crossModel` on its provider and model: `<tag> <key>`. */
export function selfReviews(lock: Lock, crossModel: boolean): string[] {
  const same = (a: { provider: string; model: string }, b: { provider: string; model: string }): boolean => a.provider === b.provider && (!crossModel || a.model === b.model);
  return Object.entries(lock.entries).flatMap(([tag, entries]) =>
    Object.entries(entries)
      .filter(([, e]) => e.translator !== undefined && e.review !== undefined && same(e.translator, e.review))
      .map(([key]) => `${tag} ${key}`),
  );
}

/**
 * The runner's exit code once the child has exited, and the lock's self-reviews: the child's own nonzero code (a stop
 * at a cap, a refusal, a usage error), 1 when a signal ended it (the routing kill included), else 1 when the lock
 * shows a self-review, else 0.
 */
export function finish(lockFile: string, code: number | null, crossModel: boolean): { exitCode: number; self: string[] } {
  const self = existsSync(lockFile) ? selfReviews(parseLock(readFileSync(lockFile, 'utf8'), lockFile), crossModel) : [];
  const exitCode = code === null ? 1 : code !== 0 ? code : self.length > 0 ? 1 : 0;
  return { exitCode, self };
}

const pair = (text: string): { calls: number; outputTokens: number } => {
  const [calls, outputTokens] = text.split(',').map(Number);
  if (!Number.isInteger(calls) || !Number.isInteger(outputTokens)) throw new Error(`not <calls>,<tokens>: ${text}`);
  return { calls: calls as number, outputTokens: outputTokens as number };
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const split = process.argv.indexOf('--');
  const own = split < 0 ? process.argv.slice(2) : process.argv.slice(2, split);
  const passed = split < 0 ? [] : process.argv.slice(split + 1);
  const { values } = parseArgs({
    args: own,
    options: {
      root: { type: 'string' },
      cli: { type: 'string' },
      'go-ahead': { type: 'string' },
      caps: { type: 'string' },
      marker: { type: 'string' },
      events: { type: 'string' },
      spent: { type: 'string', multiple: true, default: [] },
      'cross-model': { type: 'boolean', default: false },
    },
  });
  const [root, cli, id, capsText, markerText, eventsFile] = [values.root, values.cli, values['go-ahead'], values.caps, values.marker, values.events];
  if ([root, cli, id, capsText, markerText, eventsFile].some((v) => v === undefined)) throw new Error('usage: see drill/run.ts');
  const lockFile = path.join(path.resolve(root as string), 'i18n/translate.lock');
  const others = (values.spent ?? []).map((f) => spentIn(path.resolve(f), id as string));
  const left = remaining(pair(capsText as string), others);
  const marker = remaining(pair(markerText as string), others);
  const before = spentIn(lockFile, id as string);
  const events: Record<string, unknown>[] = [];
  const event = (e: Record<string, unknown>): void => {
    events.push({ t: new Date().toISOString(), ...e });
    writeFileSync(eventsFile as string, `${JSON.stringify(events, null, 1)}\n`);
  };
  const args = ['translate', '--go-ahead', id as string, '--max-calls', String(left.calls), '--max-output-tokens', String(left.outputTokens), ...passed, '--root', path.resolve(root as string)];
  const child = spawn(process.execPath, [path.resolve(cli as string), ...args], { cwd: path.resolve(root as string), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = (eventsFile as string).replace(/\.events\.json$/, '');
  child.stdout.pipe(createWriteStream(`${prefix}.stdout.txt`));
  child.stderr.pipe(createWriteStream(`${prefix}.stderr.txt`));
  event({ event: 'start', pid: child.pid, args, spentElsewhere: others, inThisLock: before, left, marker });
  let stdout = '';
  let routed = false;
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += String(chunk);
    if (routed) return;
    const line = stdout.split('\n').find((l) => / translates, .* reviews/.test(l));
    if (line === undefined) return;
    routed = true;
    const check = routingCheck(line, values['cross-model'] === true);
    event({ event: 'routing', line, pairs: check.pairs, crossProvider: check.crossProvider, crossModel: check.crossModel });
    if (!check.ok) {
      event({ event: 'kill', why: values['cross-model'] === true ? 'a row\'s translating model also reviews (PD-129)' : 'the routing line is not cross-provider (PD-95, PD-96)' });
      process.kill(-(child.pid as number), 'SIGKILL');
    }
  });
  let lastCalls = before.calls;
  let crossed = false;
  const timer = setInterval(() => {
    let ledger: Ledger | undefined;
    try {
      ledger = parseLock(readFileSync(lockFile, 'utf8'), lockFile).ledger[id as string] as Ledger | undefined;
    } catch {
      return;
    }
    if (ledger === undefined) return;
    if (ledger.calls !== lastCalls) {
      lastCalls = ledger.calls;
      const last = ledger.log.at(-1);
      event({ event: 'reserve', calls: ledger.calls, kind: last?.kind, language: last?.language, row: last?.row, provider: last?.provider, model: last?.model });
    }
    const settled = ledger.log.filter((r) => r.estimated !== true).reduce((n, r) => n + r.outputTokens, 0);
    if (!crossed && (ledger.calls > marker.calls || settled > marker.outputTokens)) {
      crossed = true;
      event({ event: 'overrun-marker', calls: ledger.calls, settled, note: 'logged, not a stop (PD-49)' });
    }
  }, 200);
  child.on('exit', (code, signal) => {
    clearInterval(timer);
    event({ event: 'exit', code, signal, inThisLock: spentIn(lockFile, id as string) });
    const { exitCode, self } = finish(lockFile, code, values['cross-model'] === true);
    if (self.length > 0) event({ event: 'self-reviews', count: self.length, entries: self.slice(0, 20) });
    process.exitCode = exitCode;
  });
}
