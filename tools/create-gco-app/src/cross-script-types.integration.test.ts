/**
 * A caller's `tsc` compiles a bound host's source under the caller's own settings. These tests type-check the
 * generated pair, a host `tenant` and a caller `api` bound to its class, as the caller's program sees them: the host's
 * `#/` imports must reach the host's own modules and `Env`, never the caller's modules of the same name.
 */
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addBinding, addComponent, addDatabase, addDurableObject } from './add.js';

const DEVKIT = path.resolve(import.meta.dirname, '../../..');
const ROOT_I18N = path.join(import.meta.dirname, '../templates/root/i18n');

/** Packages the pair's sources import, linked from the devkit's own install. */
const LINKS: Record<string, string> = {
  zod: 'node_modules/.pnpm/node_modules/zod',
  'drizzle-orm': 'node_modules/.pnpm/node_modules/drizzle-orm',
  '@cloudflare/workers-types': 'node_modules/.pnpm/node_modules/@cloudflare/workers-types',
  '@galanov-and-co/workers-logging': 'packages/workers-logging',
  '@galanov-and-co/do-scheduler': 'packages/do-scheduler',
  '@galanov-and-co/config-typescript': 'configs/typescript',
};

/** A probe in the caller: it calls the host's class typed by the host, imported as a type only. */
const PROBE = `import type { Tenant } from '@worker/tenant';

import type { Item } from '@/example/index.js';

type HostEnv = ConstructorParameters<typeof Tenant>[1];
type HostItem = Awaited<ReturnType<Tenant['listItems']>>[number];

export async function probe(tenant: DurableObjectStub<Tenant>, hostEnv: HostEnv, mine: Item): Promise<string> {
  const added = await tenant.addItem('first');
  const items: HostItem[] = await tenant.listItems();
  // @ts-expect-error -- the host's Item has no field the caller's Item of the same module name has
  void items[0]?.callerOnly;
  // @ts-expect-error -- the host's Env binds no database the caller binds
  void hostEnv.DB_AUDIT;
  return String(added) + mine.callerOnly;
}
`;

/** The caller's own \`example\` module, the name the host's class reaches through \`#/\`. */
const CALLER_EXAMPLE = `export interface Item {
  readonly callerOnly: string;
}
`;

let root: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'create-gco-app-cross-script-'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'pair', version: '0.0.1' }), 'utf-8');
  await writeFile(
    path.join(root, '.gco.spec.json'),
    JSON.stringify({
      org: 'test-org',
      domain: 'test.example.com',
      components: [],
      databases: [],
      i18n: { defaultLocale: 'en', maxTier: 1 },
    }),
    'utf-8',
  );
  await cp(ROOT_I18N, path.join(root, 'i18n'), { recursive: true });
  await addDurableObject('tenant', { projectRoot: root });
  await addDatabase('d1', 'audit', { projectRoot: root });
  await addComponent('worker', 'api', { projectRoot: root, databases: ['audit'] });
  await addBinding('api', { kind: 'durable-object', to: 'tenant', class: 'Tenant' }, { projectRoot: root });

  const api = path.join(root, 'edge', 'workers', 'api');
  await mkdir(path.join(api, 'src', 'example'), { recursive: true });
  await writeFile(path.join(api, 'src', 'example', 'index.ts'), CALLER_EXAMPLE, 'utf-8');
  await writeFile(path.join(api, 'src', 'probe.ts'), PROBE, 'utf-8');
  for (const [name, target] of Object.entries(LINKS)) {
    const link = path.join(root, 'node_modules', name);
    await mkdir(path.dirname(link), { recursive: true });
    await symlink(path.join(DEVKIT, target), link, 'dir');
  }
  await mkdir(path.join(api, 'node_modules', '@worker'), { recursive: true });
  await symlink(path.join(root, 'edge', 'workers', 'tenant'), path.join(api, 'node_modules', '@worker', 'tenant'), 'dir');
}, 120_000);

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The caller's program over `files`, with its own tsconfig; only the ambient types its source needs. */
function callerDiagnostics(files: string[]): string[] {
  const api = path.join(root, 'edge', 'workers', 'api');
  const config = ts.getParsedCommandLineOfConfigFile(path.join(api, 'tsconfig.json'), { types: ['@cloudflare/workers-types'] }, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => {
      throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    },
  });
  if (config === undefined) throw new Error('the caller has no tsconfig');
  const program = ts.createProgram(
    files.map((f) => path.join(api, f)),
    config.options,
  );
  return ts.getPreEmitDiagnostics(program).map((d) => {
    const where = d.file ? `${path.relative(root, d.file.fileName)}: ` : '';
    return where + ts.flattenDiagnosticMessageText(d.messageText, '\n');
  });
}

describe("a caller's tsc on a bound host's source", () => {
  it("type-checks the host's class with the host's own modules and Env, beside caller modules of the same name", () => {
    expect(callerDiagnostics(['src/probe.ts', 'src/worker.generated.ts', 'src/env.schema.ts'])).toEqual([]);
  });

  it("is what the check proves: the same class reaching its module through '@/' takes the caller's module", async () => {
    const tenant = path.join(root, 'edge', 'workers', 'tenant', 'src', 'tenant.ts');
    const original = await readFile(tenant, 'utf-8');
    expect(original).toContain("from '#/example/index.js'");
    await writeFile(tenant, original.replace("from '#/example/index.js'", "from '@/example/index.js'"), 'utf-8');
    try {
      expect(callerDiagnostics(['src/probe.ts']).join('\n')).toContain("Unused '@ts-expect-error' directive");
    } finally {
      await writeFile(tenant, original, 'utf-8');
    }
  });
});
