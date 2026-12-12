import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';

import type { Binding, Component } from '../manifest.js';
import type { Rule, RuleResult } from '../types.js';

/**
 * The marks around a worker's generated bindings region in `wrangler.toml`. A copy of create-gco-app's
 * `src/generated/marks.ts`, which writes the region; `tests/binding-parity.unit.test.ts` fails when the two differ.
 */
export const BINDINGS_BEGIN_MARK =
  '# BEGIN generated: bindings — change with `create-gco-app add`; edit only the ids it leaves for you';
export const BINDINGS_END_MARK = '# END generated: bindings';

const GENERATED_FILE = 'src/worker.generated.ts';
/** One entry of the generated file's `bindings` list, as create-gco-app writes it: one per line. */
const GENERATED_D1 = /\{\s*name:\s*'([^']+)',\s*kind:\s*'d1'/;
/** A Durable Object or service entry of the generated `bindings` list: its env name and kind. */
const GENERATED_CROSS_SCRIPT = /\{\s*name:\s*'([^']+)',\s*kind:\s*'(durable-object|worker)'/;

type Region = { text: string } | { problem: string } | undefined;

/** The region's text between its marks; undefined when the file has no begin mark, so it predates the region. */
function regionOf(wrangler: string, file: string): Region {
  const lines = wrangler.split('\n').map((line) => line.trimEnd());
  const begin = lines.indexOf(BINDINGS_BEGIN_MARK);
  if (begin === -1) return undefined;
  const end = lines.indexOf(BINDINGS_END_MARK, begin + 1);
  if (end === -1) return { problem: `${file} never closes its generated bindings region with "${BINDINGS_END_MARK}"` };
  return { text: lines.slice(begin + 1, end).join('\n') };
}

/** The envs create-gco-app writes a D1 block for in the region: `''` is the top level. */
const TEMPLATE_ENVS = ['', 'staging', 'production'] as const;

/**
 * The D1 binding names of each env block the template writes in the region. A template env with no block reads as
 * binding nothing, so a deleted block is found; an env the template does not write is the product's, and not read.
 */
function regionD1Bindings(region: Record<string, unknown>): Map<string, string[]> {
  const namesOf = (table: unknown): string[] => {
    const d1 = (table as { d1_databases?: unknown } | undefined)?.d1_databases;
    return Array.isArray(d1) ? d1.map((b) => (b as { binding?: unknown }).binding).filter((b) => typeof b === 'string') : [];
  };
  const envs = (typeof region['env'] === 'object' && region['env'] !== null ? region['env'] : {}) as Record<string, unknown>;
  return new Map(TEMPLATE_ENVS.map((env) => [env, namesOf(env === '' ? region : envs[env])]));
}

/** The array-of-tables header of an env's D1 blocks. */
const d1Table = (env: string): string => (env === '' ? '[[d1_databases]]' : `[[env.${env}.d1_databases]]`);

const blockLabel = (env: string): string => (env === '' ? 'The top level' : `[env.${env}]`);

/** `chat-room` → `CHAT_ROOM`; `ChatRoom` → `CHAT_ROOM`. */
function upperSnake(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toUpperCase();
}

/**
 * The env name create-gco-app gives a binding: `DB_<DATABASE>` for a D1, the class in upper snake case for a Durable
 * Object, the called worker's name in upper snake case for a service. A test holds it equal to create-gco-app's
 * `bindingEnvName`, which writes the names this rule checks.
 */
export function bindingEnvName(binding: Binding): string {
  if (binding.kind === 'd1') return `DB_${binding.to.toUpperCase()}`;
  if (binding.kind === 'durable-object') return upperSnake(binding.class ?? '');
  return upperSnake(binding.to);
}

/** A Durable Object or service binding as the manifest records it, with the env name create-gco-app gives it. */
interface CrossScriptBinding {
  readonly kind: 'durable-object' | 'worker';
  readonly to: string;
  readonly class?: string;
  readonly envName: string;
}

const describeBinding = (b: CrossScriptBinding): string =>
  b.kind === 'durable-object' ? `Durable Object binding "${b.envName}" (${b.to} ${b.class ?? ''})` : `service binding "${b.envName}" (${b.to})`;

type ResultOf = (file: string, message: string, action: string) => RuleResult;

/** A table's array-of-tables entries, each a record; anything else reads as none. */
function entriesOf(table: unknown, key: string): Record<string, unknown>[] {
  let value: unknown = table;
  for (const part of key.split('.')) value = (value as Record<string, unknown> | undefined)?.[part];
  return Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : [];
}

/** The script names a worker deploys as, by template env (`''` is the top level), read from its whole `wrangler.toml`. */
async function scriptNames(projectRoot: string, target: Component): Promise<Map<string, string> | undefined> {
  let config: Record<string, unknown>;
  try {
    config = parse(await readFile(path.join(projectRoot, target.path, 'wrangler.toml'), 'utf-8'));
  } catch {
    return undefined;
  }
  const envs = (config['env'] ?? {}) as Record<string, { name?: unknown } | undefined>;
  const names = new Map<string, string>();
  for (const env of TEMPLATE_ENVS) {
    const name = env === '' ? config['name'] : envs[env]?.name;
    if (typeof name === 'string') names.set(env, name);
  }
  return names;
}

/** Whether host `host` exports `cls`: its manifest classes, its region's `[exports.<Class>]` and its classes module. */
async function hostExportProblems(projectRoot: string, host: Component, cls: string): Promise<string[]> {
  const problems: string[] = [];
  if (!(host.classes ?? []).includes(cls)) problems.push(`.gco.spec.json lists no class "${cls}" on host "${host.name}"`);
  try {
    const config = parse(await readFile(path.join(projectRoot, host.path, 'wrangler.toml'), 'utf-8'));
    const exported = (config['exports'] ?? {}) as Record<string, unknown>;
    if (!(cls in exported)) problems.push(`${path.posix.join(host.path, 'wrangler.toml')} has no [exports.${cls}] table`);
  } catch {
    problems.push(`${path.posix.join(host.path, 'wrangler.toml')} cannot be read`);
  }
  try {
    const classesModule = await readFile(path.join(projectRoot, host.path, 'src/classes.generated.ts'), 'utf-8');
    if (!new RegExp(`export \\{ ${cls} \\} from `).test(classesModule)) {
      problems.push(`${path.posix.join(host.path, 'src/classes.generated.ts')} does not export ${cls}`);
    }
  } catch {
    problems.push(`${path.posix.join(host.path, 'src/classes.generated.ts')} is missing`);
  }
  return problems;
}

/**
 * The Durable Object and service bindings of `worker`: each in the manifest, in the generated file and in every
 * template env of the region, each naming the script the bound worker deploys as in that env, and each class one its
 * host exports.
 */
async function crossScriptParity(
  projectRoot: string,
  worker: Component,
  components: Component[],
  region: Record<string, unknown>,
  generated: string | undefined,
  result: ResultOf,
): Promise<RuleResult[]> {
  const wranglerFile = path.posix.join(worker.path, 'wrangler.toml');
  const generatedFile = path.posix.join(worker.path, GENERATED_FILE);
  const bound: CrossScriptBinding[] = (worker.bindings ?? []).flatMap((b) =>
    b.kind === 'durable-object' || b.kind === 'worker'
      ? [{ kind: b.kind, to: b.to, ...(b.class === undefined ? {} : { class: b.class }), envName: bindingEnvName(b) }]
      : [],
  );
  const byName = new Map(bound.map((b) => [b.envName, b]));
  const findings: RuleResult[] = [];
  const removeFix = (name: string, kind: string): string =>
    `Remove ${name} there, or bind it in .gco.spec.json with create-gco-app add binding ${worker.name} ${kind} ...`;
  const restoreFix = (b: CrossScriptBinding): string =>
    `Restore it from version control (git diff and git log -p -- ${generatedFile} and ${wranglerFile} show where it went), ` +
    `or remove ${b.kind} ${b.to} from this worker's bindings in .gco.spec.json`;

  if (generated !== undefined) {
    const listed = new Map(
      generated.split('\n').flatMap((line) => {
        const match = GENERATED_CROSS_SCRIPT.exec(line);
        return match ? [[match[1]!, match[2]!] as const] : [];
      }),
    );
    for (const b of bound) {
      if (listed.get(b.envName) !== b.kind) {
        findings.push(result(generatedFile, `${GENERATED_FILE} has no ${describeBinding(b)}, which .gco.spec.json binds`, restoreFix(b)));
      }
    }
    for (const [name, kind] of listed) {
      if (byName.get(name)?.kind !== kind) {
        findings.push(result(generatedFile, `${GENERATED_FILE} lists ${kind} binding "${name}", which .gco.spec.json does not bind`, removeFix(name, kind)));
      }
    }
  }

  const envs = (typeof region['env'] === 'object' && region['env'] !== null ? region['env'] : {}) as Record<string, unknown>;
  const targetNames = new Map<string, Map<string, string> | undefined>();
  for (const b of bound) {
    const target = components.find((c) => c.name === b.to);
    if (target === undefined) {
      findings.push(result('.gco.spec.json', `The ${describeBinding(b)} names worker "${b.to}", which .gco.spec.json does not have`, restoreFix(b)));
      continue;
    }
    if (!targetNames.has(b.to)) targetNames.set(b.to, await scriptNames(projectRoot, target));
    if (b.kind === 'durable-object') {
      for (const problem of await hostExportProblems(projectRoot, target, b.class ?? '')) {
        findings.push(
          result(
            '.gco.spec.json',
            `The ${describeBinding(b)} names a class its host does not export: ${problem}`,
            `Bind a class host "${b.to}" exports, or add ${b.class ?? ''} to it with create-gco-app add durable-object ${b.to} --class ${b.class ?? ''}`,
          ),
        );
      }
    }
  }

  for (const env of TEMPLATE_ENVS) {
    const table = env === '' ? region : envs[env];
    const label = blockLabel(env);
    const objects = entriesOf(table, 'durable_objects.bindings').map((e) => ({ name: e['name'], script: e['script_name'], cls: e['class_name'] }));
    const services = entriesOf(table, 'services').map((e) => ({ name: e['binding'], script: e['service'], cls: undefined }));
    for (const [kind, entries] of [['durable-object', objects], ['worker', services]] as const) {
      for (const b of bound.filter((x) => x.kind === kind)) {
        const entry = entries.find((e) => e.name === b.envName);
        if (entry === undefined) {
          findings.push(result(wranglerFile, `${label} of the generated bindings region has no ${describeBinding(b)}, which .gco.spec.json binds`, restoreFix(b)));
          continue;
        }
        const script = targetNames.get(b.to)?.get(env);
        if (script !== undefined && entry.script !== script) {
          findings.push(
            result(
              wranglerFile,
              `${label} of the generated bindings region points ${describeBinding(b)} at script "${String(entry.script)}", but "${b.to}" deploys there as "${script}"`,
              `Set ${kind === 'durable-object' ? 'script_name' : 'service'} = "${script}" there, as create-gco-app add wrote it`,
            ),
          );
        }
        if (kind === 'durable-object' && entry.cls !== b.class) {
          findings.push(
            result(wranglerFile, `${label} of the generated bindings region gives ${describeBinding(b)} class_name "${String(entry.cls)}"`, `Set class_name = "${b.class ?? ''}" there`),
          );
        }
      }
      for (const e of entries.filter((x) => typeof x.name === 'string' && byName.get(x.name)?.kind !== kind)) {
        findings.push(
          result(wranglerFile, `${label} of the generated bindings region binds ${kind} "${String(e.name)}", which .gco.spec.json does not bind`, removeFix(String(e.name), kind)),
        );
      }
    }
  }
  return findings;
}

async function workerParity(projectRoot: string, worker: Component, components: Component[]): Promise<RuleResult[]> {
  const wranglerFile = path.posix.join(worker.path, 'wrangler.toml');
  let wrangler: string;
  try {
    wrangler = await readFile(path.join(projectRoot, wranglerFile), 'utf-8');
  } catch {
    return []; // a missing wrangler.toml is the scaffold rule's to report
  }
  const region = regionOf(wrangler, wranglerFile);
  if (region === undefined) return [];

  const result = (file: string, message: string, action: string): RuleResult => ({
    resource: worker.path,
    file,
    message,
    action,
  });
  if ('problem' in region) {
    return [result(wranglerFile, region.problem, `Put "${BINDINGS_END_MARK}" back after the region's last binding`)];
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = parse(region.text);
  } catch (error) {
    return [
      result(
        wranglerFile,
        `${wranglerFile}'s generated bindings region does not parse as TOML: ${(error as Error).message.split('\n')[0]}`,
        'Restore the region to what create-gco-app add wrote, keeping each database_id',
      ),
    ];
  }

  const bound = (worker.bindings ?? []).filter((b) => b.kind === 'd1');
  const expected = new Map(bound.map((b) => [bindingEnvName(b), b.to]));
  const findings: RuleResult[] = [];
  const restoreGenerated = `Restore it from version control (git diff and git log -p -- ${path.posix.join(worker.path, GENERATED_FILE)} show where it went)`;
  const restoreEntry = (name: string): string =>
    `${restoreGenerated}, or remove ${expected.get(name)} from this worker's bindings in .gco.spec.json`;
  const addFix = (env: string, name: string): string =>
    `Restore that block from version control (git diff and git log -p -- ${wranglerFile} show where it went). Or add a ${d1Table(env)} table with binding = "${name}" inside the region, as the other environments hold it, or remove ${expected.get(name)} from this worker's bindings in .gco.spec.json`;
  const removeFix = (name: string): string =>
    `Remove ${name} there, or bind its database in .gco.spec.json with create-gco-app add binding ${worker.name} d1 <database>`;

  const generatedFile = path.posix.join(worker.path, GENERATED_FILE);
  let generated: string | undefined;
  try {
    generated = await readFile(path.join(projectRoot, generatedFile), 'utf-8');
  } catch {
    findings.push(
      result(generatedFile, `${generatedFile} is missing, so its D1 bindings cannot be checked against .gco.spec.json`, restoreGenerated),
    );
  }
  if (generated !== undefined) {
    const listed = generated.split('\n').flatMap((line) => GENERATED_D1.exec(line)?.[1] ?? []);
    for (const name of expected.keys()) {
      if (!listed.includes(name)) {
        findings.push(result(generatedFile, `${GENERATED_FILE} has no D1 binding "${name}", which .gco.spec.json binds`, restoreEntry(name)));
      }
    }
    for (const name of listed.filter((n) => !expected.has(n))) {
      findings.push(
        result(generatedFile, `${GENERATED_FILE} lists D1 binding "${name}", which .gco.spec.json does not bind`, removeFix(name)),
      );
    }
  }

  findings.push(...(await crossScriptParity(projectRoot, worker, components, parsed, generated, result)));

  for (const [env, names] of regionD1Bindings(parsed)) {
    const label = blockLabel(env);
    for (const name of expected.keys()) {
      if (!names.includes(name)) {
        findings.push(
          result(wranglerFile, `${label} of the generated bindings region has no D1 binding "${name}", which .gco.spec.json binds`, addFix(env, name)),
        );
      }
    }
    for (const name of names.filter((n) => !expected.has(n))) {
      findings.push(
        result(wranglerFile, `${label} of the generated bindings region binds D1 "${name}", which .gco.spec.json does not bind`, removeFix(name)),
      );
    }
  }
  return findings;
}

/**
 * A worker's bindings are written three times: in `.gco.spec.json`, in its generated `src/worker.generated.ts`
 * (which its env schema, types, tests and lint read) and in every env block of its `wrangler.toml` region (which
 * wrangler deploys). This rule fails where they differ, so a binding dropped from one environment fails CI instead of
 * deploying a worker whose env schema refuses to start. A Durable Object or service binding is also checked against
 * the worker it binds: each env's `script_name` or `service` is the name that worker deploys as there, and each class is
 * one its host exports. It reads only workers whose `wrangler.toml` holds the region: one scaffolded before the region
 * (nightale's `api`, whose own class is bound through legacy `[[migrations]]`) has no generated part to compare.
 */
export const bindingParityRule: Rule = {
  name: 'binding-parity',
  async run(projectRoot, manifest) {
    const workers = manifest.spec.components.filter((c) => c.type === 'worker');
    return (await Promise.all(workers.map((w) => workerParity(projectRoot, w, workers)))).flat();
  },
};
