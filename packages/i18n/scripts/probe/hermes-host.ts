/**
 * The Hermes half of the probe: a host the app on a simulator or emulator talks to.
 *
 *   node scripts/probe/hermes-host.ts <port> <outdir> --cldr <dir> --formatjs <node_modules holding @formatjs/*>
 *
 * Hermes cannot be driven from Node, so a probe app asks this host what to run and posts its raw output back;
 * the host judges it with the same `judge` every other engine uses and writes one result per post, in the shape
 * `registry-probe.ts write` reads (`hermes-ios.json`, `hermes-android.json`: the FormatJS run, which is Hermes as
 * shipped under decisions.md PD-05; the native run is written beside it for the record).
 *
 * The app's contract (Phase 3 S1/S4, the p3-b spike app):
 * - `GET /plan` → `{ mode: "probe" }`; `GET /inputs` → `{ codes, inputs, dataMap }`, where `dataMap[code][pkg]`
 *   names the FormatJS locale-data file the app loads for that code and package (the code's truncation chain,
 *   then its CLDR alias target's: `kmr` loads `ku`);
 * - `GET /fjs/<pkg>/<file>` → that file's `__addLocaleData` argument;
 * - `POST /result/<name>` with `{ kind: "probe", variant, engine, raw, elapsedMs, extra }`, `name` being
 *   `hermes-native-<os>` or `hermes-formatjs-<os>`; the app runs `probeIntl` from `probe-intl.ts` verbatim.
 */

import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

import { REGISTRY_YAML, openCldr, registryCodes, toResult } from '../registry-probe.ts';
import { runNode, truncationChain } from './engines.ts';
import { buildInputs } from './judge.ts';
import type { RawProbe } from './probe-intl.ts';

const [port = '29076', outDir = '.'] = process.argv.slice(2);
const option = (name: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  const value = i >= 0 ? process.argv[i + 1] : undefined;
  if (value === undefined) throw new Error(`--${name} is required`);
  return value;
};
const cldr = openCldr(option('cldr'));
const fjsRoot = path.join(option('formatjs'), '@formatjs');
mkdirSync(outDir, { recursive: true });

const { codes, scripts } = registryCodes(readFileSync(REGISTRY_YAML, 'utf8'));
const { inputs } = buildInputs(codes, scripts, cldr);
const reference = runNode(codes, inputs).raw;
const PKGS = ['intl-pluralrules', 'intl-numberformat', 'intl-datetimeformat', 'intl-relativetimeformat', 'intl-listformat'];
const available = Object.fromEntries(
  PKGS.map((p) => [
    p,
    new Set(
      readdirSync(path.join(fjsRoot, p, 'locale-data'))
        .filter((f) => f.endsWith('.js'))
        .map((f) => f.slice(0, -3)),
    ),
  ]),
);
const fileFor = (pkg: string, code: string): string | null => {
  const chain = [...truncationChain(code), ...truncationChain(cldr.localeName(code) ?? code)];
  return chain.find((tag) => available[pkg]?.has(tag)) ?? null;
};
const dataMap = Object.fromEntries(codes.map((c) => [c, Object.fromEntries(PKGS.map((p) => [p, fileFor(p, c)]))]));
writeFileSync(path.join(outDir, 'formatjs-map.json'), JSON.stringify(dataMap, null, 1));

/** The object literal a FormatJS locale-data file passes to `__addLocaleData`. */
function extract(pkg: string, file: string): unknown {
  const src = readFileSync(path.join(fjsRoot, pkg, 'locale-data', `${file}.js`), 'utf8');
  const a = src.indexOf('__addLocaleData(') + '__addLocaleData('.length;
  let depth = 0;
  let b = -1;
  let inString = false;
  for (let i = a; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) {
      b = i + 1;
      break;
    }
  }
  return JSON.parse(src.slice(a, b));
}

const log = (message: string): void => appendFileSync(path.join(outDir, 'host.log'), `${new Date().toISOString()} ${message}\n`);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://host');
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  if (req.method === 'GET' && url.pathname === '/plan') return send(200, { mode: 'probe' });
  if (req.method === 'GET' && url.pathname === '/inputs') return send(200, { codes, inputs, dataMap });
  const fjs = url.pathname.match(/^\/fjs\/([a-z-]+)\/([A-Za-z0-9-]+)$/);
  if (req.method === 'GET' && fjs) {
    try {
      return send(200, extract(fjs[1] ?? '', fjs[2] ?? ''));
    } catch (error) {
      log(`fjs ${fjs[1]} ${fjs[2]} ${String(error)}`);
      return send(404, { error: String(error) });
    }
  }
  const result = url.pathname.match(/^\/result\/([A-Za-z0-9._-]+)$/);
  if (req.method === 'POST' && result) {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const name = result[1] ?? 'unnamed';
      const body = Buffer.concat(chunks).toString('utf8');
      writeFileSync(path.join(outDir, `${name}.raw.json`), body);
      log(`result ${name} ${body.length} bytes`);
      try {
        const message = JSON.parse(body) as { kind: string; engine: unknown; raw: RawProbe; elapsedMs: number; extra?: unknown };
        if (message.kind === 'probe') {
          const os = name.endsWith('-ios') ? 'ios' : 'android';
          const engine = name.startsWith('hermes-formatjs-') ? `hermes-${os}` : `hermes-native-${os}`;
          const info = message.engine as { hermes?: Record<string, unknown>; platform?: string; osVersion?: unknown };
          const build = `hermes ${JSON.stringify(info.hermes ?? {})} on ${info.platform} ${String(info.osVersion)}${
            engine.startsWith('hermes-native') ? ' (native Intl)' : ' (FormatJS polyfill-force, collator native)'
          }`;
          const judged = toResult(engine, { build, raw: message.raw }, codes, cldr, reference, message.elapsedMs, message.extra);
          writeFileSync(path.join(outDir, `${engine}.json`), `${JSON.stringify(judged)}\n`);
          log(`judged ${engine}`);
        }
      } catch (error) {
        log(`judge ${name} failed: ${error instanceof Error ? error.stack : String(error)}`);
      }
      send(200, { ok: true });
    });
    return;
  }
  send(404, { error: 'not found' });
});
server.listen(Number(port), '127.0.0.1', () => log(`listening on 127.0.0.1:${port}; ${codes.length} codes`));
