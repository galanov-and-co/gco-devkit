import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';

import type { Component } from '../manifest.js';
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

async function workerParity(projectRoot: string, worker: Component): Promise<RuleResult[]> {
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
  const expected = new Map(bound.map((b) => [`DB_${b.to.toUpperCase()}`, b.to]));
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
 * A worker's D1 bindings are written three times: in `.gco.spec.json`, in its generated `src/worker.generated.ts`
 * (which its env schema, types, tests and lint read) and in every env block of its `wrangler.toml` region (which
 * wrangler deploys). This rule fails where they differ, so a binding dropped from one environment fails CI instead of
 * deploying a worker whose env schema refuses to start. It reads only workers whose `wrangler.toml` holds the region:
 * one scaffolded before the region has no generated part to compare.
 */
export const bindingParityRule: Rule = {
  name: 'binding-parity',
  async run(projectRoot, manifest) {
    const workers = manifest.spec.components.filter((c) => c.type === 'worker');
    return (await Promise.all(workers.map((w) => workerParity(projectRoot, w)))).flat();
  },
};
