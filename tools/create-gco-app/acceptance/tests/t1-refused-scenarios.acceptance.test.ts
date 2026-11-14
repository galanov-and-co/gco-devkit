/**
 * T1 structural — the shapes the scaffolder refuses (`REFUSED_SCENARIOS`).
 *
 * A refused shape has no scaffold to check, so what is asserted is the refusal
 * itself, on both entry points: `createProject()` refuses before it writes the
 * project directory, and the incremental `add` path, on a project created with
 * the scenario's components, refuses the database that breaks the rule and
 * leaves the project as it was.
 *
 * Both entries are here because a project has one Postgres database: a hub
 * tenant has one, and each database package builds its own migration image.
 * `multi-postgres` is the bare shape; `full-multi-stack-two-postgres` is the
 * superset scaffold's shape before that rule, with every component type beside it.
 */

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { addDatabase, resolveDatabasePath } from '../../src/add.js';
import { createProject } from '../../src/create.js';
import { makeScenarioDir, REFUSED_SCENARIOS, type RefusedScenario } from '../harness/index.js';

/** `createProject()` input for a scenario, grouped by type. */
function createInput(scenario: RefusedScenario, targetDir: string): Parameters<typeof createProject>[0] {
  const names = <T extends string>(items: readonly { type: T; name: string }[], type: T): string[] | undefined => {
    const matched = items.filter((i) => i.type === type).map((i) => i.name);
    return matched.length > 0 ? matched : undefined;
  };
  return {
    projectName: 'acceptance-app',
    org: 'acceptance-org',
    domain: 'acceptance.example.com',
    targetDir,
    components: {
      frontend: names(scenario.components, 'frontend'),
      worker: names(scenario.components, 'worker'),
      go: names(scenario.components, 'go'),
      mobile: names(scenario.components, 'mobile'),
    },
    databases: { d1: names(scenario.databases, 'd1'), postgres: names(scenario.databases, 'postgres') },
    install: false,
    git: false,
    seedWiki: false,
  };
}

describe('planted skip-lint red run', () => {
  const gate = { skip: true };
  it.skip('planted .skip', () => undefined);
  it.only('planted .only', () => undefined);
  it.todo('planted .todo');
  it('planted gate early return', () => {
    if (gate.skip) return;
    expect(gate.skip).toBe(false);
  });
});

describe('T1 — refused scenarios [T1]', () => {
  for (const scenario of REFUSED_SCENARIOS) {
    it(`${scenario.slug} — create refuses it before writing the project`, async () => {
      const projectDir = path.join(await makeScenarioDir(`${scenario.slug}-refused-create`), 'acceptance-app');

      await expect(createProject(createInput(scenario, projectDir))).rejects.toThrow(scenario.createRefusal);
      expect(existsSync(projectDir)).toBe(false);
    });

    it(`${scenario.slug} — add refuses the database that breaks the rule, and writes nothing`, async () => {
      const projectDir = path.join(await makeScenarioDir(`${scenario.slug}-refused-add`), 'acceptance-app');
      await createProject(createInput({ ...scenario, databases: [] }, projectDir));
      // Every database up to and including the first Postgres one is allowed; each Postgres one after it is refused.
      const firstPostgres = scenario.databases.findIndex((d) => d.type === 'postgres');
      const allowed = scenario.databases.filter((d, i) => i <= firstPostgres || d.type !== 'postgres');
      const refused = scenario.databases.filter((d, i) => i > firstPostgres && d.type === 'postgres');
      for (const db of allowed) await addDatabase(db.type, db.name, { projectRoot: projectDir });
      const spec = await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8');

      // §6.4 no-op guard: a scenario with no second Postgres database refuses nothing.
      expect(refused.length).toBeGreaterThan(0);
      for (const db of refused) {
        await expect(addDatabase(db.type, db.name, { projectRoot: projectDir })).rejects.toThrow(
          scenario.addRefusal,
        );
        expect(existsSync(path.join(projectDir, resolveDatabasePath(db.type, db.name)))).toBe(false);
      }
      expect(await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8')).toBe(spec);
    });
  }
});
