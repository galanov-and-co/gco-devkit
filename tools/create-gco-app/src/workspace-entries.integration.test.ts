/**
 * `pnpm-workspace.yaml` names what the project uses, whichever command brought each part: `create` and `add` give the
 * same file, and a project without a mobile app names none of its packages.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { addComponent, addDatabase, addDurableObject } from './add.js';
import { createProject, type CreateOptions } from './create.js';
import { BUILD_APPROVALS, CATALOG_OVERRIDES, getDependencySources, PEER_ALLOWANCES } from './dependencies/sources.js';

/** Each part a project can hold, in the order `create` adds them. */
const PARTS = ['d1', 'postgres', 'website', 'worker', 'host', 'go', 'mobile'] as const;
type Part = (typeof PARTS)[number];

interface Workspace {
  packages: string[];
  allowBuilds: Record<string, boolean>;
  catalog: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
  overrides: Record<string, string>;
  peerDependencyRules?: { allowedVersions: Record<string, string> };
}

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'cga-workspace-entries-'));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** A new project holding `parts`, built by one `create`. */
async function create(...parts: Part[]): Promise<string> {
  const targetDir = path.join(await mkdtemp(path.join(root, 'p-')), 'app');
  const has = (part: Part, name: string): string[] => (parts.includes(part) ? [name] : []);
  const options: CreateOptions = {
    projectName: 'app',
    org: 'test-org',
    domain: 'app.example.com',
    targetDir,
    components: {
      website: has('website', 'main'),
      worker: has('worker', 'api'),
      go: has('go', 'server'),
      mobile: has('mobile', 'phone'),
    },
    databases: { d1: has('d1', 'store'), postgres: has('postgres', 'ledger') },
    durableObjects: has('host', 'room'),
    install: false,
    git: false,
    goModTidy: false,
    seedWiki: false,
  };
  await createProject(options);
  return targetDir;
}

async function add(projectRoot: string, part: Part): Promise<void> {
  const component = { projectRoot, skipInstall: true, skipGoModTidy: true };
  switch (part) {
    case 'd1':
      await addDatabase('d1', 'store', { projectRoot });
      return;
    case 'postgres':
      await addDatabase('postgres', 'ledger', { projectRoot });
      return;
    case 'host':
      await addDurableObject('room', { projectRoot });
      return;
    case 'website':
      await addComponent('website', 'main', component);
      return;
    case 'worker':
      await addComponent('worker', 'api', component);
      return;
    case 'go':
      await addComponent('go', 'server', component);
      return;
    case 'mobile':
      await addComponent('mobile', 'phone', component);
  }
}

const textOf = (projectRoot: string): Promise<string> => readFile(path.join(projectRoot, 'pnpm-workspace.yaml'), 'utf-8');
const parsed = async (projectRoot: string): Promise<Workspace> => parse(await textOf(projectRoot)) as Workspace;

/** The file with its `packages` list sorted: that list alone keeps the order the parts arrived in. */
function packagesSorted(text: string): string {
  return text.replace(/^packages:\n((?: {2}- .*\n)+)/, (_, list: string) => {
    const sorted = list.trimEnd().split('\n').sort().join('\n');
    return `packages:\n${sorted}\n`;
  });
}

/** The default-catalog names the project's `package.json` files hold, read here apart from the code that writes the catalog. */
async function namesInManifests(projectRoot: string): Promise<string[]> {
  const files = (await readdir(projectRoot, { recursive: true })).filter((file) => path.basename(file) === 'package.json');
  const texts = await Promise.all(files.map((file) => readFile(path.join(projectRoot, file), 'utf-8')));
  return texts.flatMap((text) => [...text.matchAll(/"([^"]+)": "catalog:"/g)].map((match) => match[1]!));
}

const pairs = PARTS.flatMap((first, i) => PARTS.slice(i + 1).map((second): [Part, Part] => [first, second]));

describe('create and add give one pnpm-workspace.yaml', () => {
  it.each(pairs)('%s and %s', async (first, second) => {
    const together = await textOf(await create(first, second));
    // Non-vacuity: the sort below read a packages list.
    expect(packagesSorted(together)).toMatch(/^packages:\n {2}- /);

    const inOrder = await create(first);
    await add(inOrder, second);
    expect(await textOf(inOrder)).toBe(together);

    const reversed = await create(second);
    await add(reversed, first);
    expect(packagesSorted(await textOf(reversed))).toBe(packagesSorted(together));
  });

  it('every part at once and one by one onto an empty project, last first', async () => {
    const together = await textOf(await create(...PARTS));
    const oneByOne = await create();
    for (const part of [...PARTS].reverse()) await add(oneByOne, part);

    expect(packagesSorted(await textOf(oneByOne))).toBe(packagesSorted(together));
  });
});

describe('a project names what it uses', () => {
  it.each([
    ['nothing', []],
    ...PARTS.map((part): [string, Part[]] => [`${part} alone`, [part]]),
    ['every part together', [...PARTS]],
  ] as [string, Part[]][])('%s', async (_name, parts) => {
    const projectRoot = await create(...parts);
    const workspace = await parsed(projectRoot);
    const { catalog } = await getDependencySources();
    const manifests = await namesInManifests(projectRoot);
    // Installed later by a script of the website, which writes them into its package.json.
    const later =
      parts.includes('website')
        ? Object.values(
            JSON.parse(
              await readFile(path.join(projectRoot, 'website/main/scripts/mode-packages.json'), 'utf-8'),
            ) as Record<string, string[]>,
          ).flat()
        : [];
    const used = new Set([...manifests, ...later, ...CATALOG_OVERRIDES.map(({ name }) => name)]);

    // The denominator: a project names some of the scaffold's catalog, and all of it only with every part.
    expect(used.size).toBeGreaterThan(20);
    expect(used.size).toBeLessThan(Object.keys(catalog).length + (parts.length === PARTS.length ? 1 : 0));
    expect(Object.keys(workspace.catalog).sort()).toEqual([...used].sort());
    expect(workspace.catalog).toEqual(Object.fromEntries([...used].map((name) => [name, catalog[name]])));
  });

  it.each([[[]], [['website']], [['d1', 'postgres', 'website', 'worker', 'host', 'go']]] as [Part[]][])(
    'no mobile app, no Tailwind, DaisyUI, React or Expo package anywhere in the file: %j',
    async (parts) => {
      const text = await textOf(await create(...parts));

      expect(text).toContain('allowBuilds:');
      expect(text).not.toMatch(/tailwind|daisyui|react|uniwind|gluestack|\bexpo\b|@sentry\/cli|@parcel\/watcher/i);
    },
  );

  it('a mobile app brings its catalogs, its peer allowances and its build approvals', async () => {
    const before = await parsed(await create('website'));
    const projectRoot = await create('website');
    await add(projectRoot, 'mobile');
    const after = await parsed(projectRoot);

    expect(before.catalogs).toBeUndefined();
    expect(after.catalogs).toEqual((await getDependencySources()).catalogs);
    expect(Object.keys(before.peerDependencyRules!.allowedVersions)).toEqual(['eslint-plugin-jsx-a11y>eslint']);
    expect(Object.keys(after.peerDependencyRules!.allowedVersions)).toEqual([
      'eslint-plugin-jsx-a11y>eslint',
      'react-native-css-interop>tailwindcss',
    ]);
    const rulings = Object.fromEntries(BUILD_APPROVALS.map(({ name, allowed }) => [name, allowed]));
    expect(Object.keys(rulings).length).toBeGreaterThan(0);
    expect(after.allowBuilds).toEqual({ ...before.allowBuilds, ...rulings });
  });

  // An install that resolves the tree afresh fails without the allowance named, and with no other one.
  it.each([
    ['website', ['eslint-plugin-jsx-a11y>eslint']],
    ['worker', ['openapi-typescript>typescript']],
    ['mobile', ['react-native-css-interop>tailwindcss']],
    ['host', undefined],
    ['go', undefined],
    ['d1', undefined],
    ['postgres', undefined],
  ] as [Part, string[] | undefined][])('%s brings the peer allowances its install needs: %j', async (part, selectors) => {
    const { peerDependencyRules } = await parsed(await create(part));
    expect(peerDependencyRules && Object.keys(peerDependencyRules.allowedVersions)).toEqual(selectors);
  });

  it("keeps a project's own ruling on a build script and its own peer allowance", async () => {
    const projectRoot = await create();
    const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
    const [allowance] = PEER_ALLOWANCES.filter(({ appliesTo }) => appliesTo({ type: 'mobile' }));
    const [ruling] = BUILD_APPROVALS.filter(({ allowed }) => allowed);
    await writeFile(
      wsPath,
      (await textOf(projectRoot))
        .replace(/^allowBuilds:\n/m, `allowBuilds:\n  '${ruling!.name}': false # ours\n`)
        .concat(`\npeerDependencyRules:\n  allowedVersions:\n    '${allowance!.selector}': '99' # ours\n`),
    );
    await add(projectRoot, 'mobile');

    const text = await textOf(projectRoot);
    expect(text).toContain(`  '${ruling!.name}': false # ours\n`);
    expect(text).toContain(`    '${allowance!.selector}': '99' # ours\n`);
    // The add did write the rest: a ruling the project had not made.
    const others = BUILD_APPROVALS.filter(({ name }) => name !== ruling!.name).map(({ name }) => name);
    expect(Object.keys((await parsed(projectRoot)).allowBuilds)).toEqual(expect.arrayContaining(others));
  });

  it.each([
    ['allowBuilds', '- esbuild'],
    ['peerDependencyRules', '- a>b'],
  ])('refuses a %s that is not a mapping before anything is written', async (key, entry) => {
    const projectRoot = await create();
    const wsPath = path.join(projectRoot, 'pnpm-workspace.yaml');
    const text = `${(await textOf(projectRoot)).replace(new RegExp(`^${key}:\\n(?: .*\\n)+`, 'm'), '')}\n${key}:\n  ${entry}\n`;
    await writeFile(wsPath, text);
    const files = (await readdir(projectRoot, { recursive: true })).sort();

    await expect(add(projectRoot, 'mobile')).rejects.toThrow(`\`${key}\` is not a mapping`);

    expect(await textOf(projectRoot)).toBe(text);
    expect((await readdir(projectRoot, { recursive: true })).sort()).toEqual(files);
  });
});
