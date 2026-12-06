import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseAllDocuments } from 'yaml';
import { describe, expect, it } from 'vitest';
import { parseProjectLockfile } from './pnpm-lockfile-document.js';
import { COPYLEFT_PROBE, mutateCopyleftLockfileEntry } from './run-mutations.js';

const PROBE = `${COPYLEFT_PROBE.name}@${COPYLEFT_PROBE.version}`;

const PROJECT = `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      lefthook:
        specifier: 2.2.2
        version: 2.2.2

packages:

  lefthook@2.2.2:
    resolution: {integrity: sha512-x}

snapshots:

  lefthook@2.2.2: {}
`;

// pnpm 12: an env document pinning pnpm itself comes first.
const ENV = `lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      pnpm:
        specifier: 12.24.0
        version: 12.24.0

packages:

  pnpm@12.24.0:
    resolution: {integrity: sha512-y}

snapshots:

  pnpm@12.24.0: {}
`;

const FORMATS = {
  'single document (pnpm 10)': PROJECT,
  'env + project documents (pnpm 12)': `---\n${ENV}\n---\n${PROJECT}`,
};

describe.each(Object.entries(FORMATS))('pnpm-lock.yaml as %s', (_name, lockfile) => {
  it('reads the project document', () => {
    const lock = parseProjectLockfile<{ importers: Record<string, unknown> }>(lockfile);
    expect(Object.keys(lock.importers['.'] as object)).toEqual(['devDependencies']);
  });

  it('injects the copyleft probe into the project document only', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lockfile-doc-'));
    await writeFile(path.join(dir, 'pnpm-lock.yaml'), lockfile, 'utf-8');
    await mutateCopyleftLockfileEntry(dir);
    const mutated = await readFile(path.join(dir, 'pnpm-lock.yaml'), 'utf-8');

    const docs = parseAllDocuments(mutated).map(
      (doc) => doc.toJS() as Record<string, Record<string, unknown>> | null,
    );
    const withProbe = docs.filter((doc) => doc && PROBE in (doc['packages'] ?? {}));
    const project = parseProjectLockfile<{ packages: object; snapshots: object }>(mutated);
    expect(withProbe).toHaveLength(1);
    expect(project.packages).toHaveProperty([PROBE]);
    expect(project.snapshots).toHaveProperty([PROBE]);
  });
});
