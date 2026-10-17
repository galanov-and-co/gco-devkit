/**
 * T1 structural — the shapes the scaffolder refuses (`REFUSED_SCENARIOS`).
 *
 * A refused shape has no scaffold to check, so what is asserted is the refusal
 * itself, on both entry points: `createProject()` refuses before it writes the
 * project directory, and the incremental `add` path refuses the database that
 * breaks the rule and leaves the project it was added to as it was.
 *
 * `multi-postgres` is here because a project has one Postgres database: a hub
 * tenant has one, and each database package builds its own migration image.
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

describe('T1 — refused scenarios [T1]', () => {
  for (const scenario of REFUSED_SCENARIOS) {
    it(`${scenario.slug} — create refuses it before writing the project`, async () => {
      const projectDir = path.join(await makeScenarioDir(`${scenario.slug}-refused-create`), 'acceptance-app');

      await expect(createProject(createInput(scenario, projectDir))).rejects.toThrow(scenario.createRefusal);
      expect(existsSync(projectDir)).toBe(false);
    });

    it(`${scenario.slug} — add refuses the database that breaks the rule, and writes nothing`, async () => {
      const projectDir = path.join(await makeScenarioDir(`${scenario.slug}-refused-add`), 'acceptance-app');
      await createProject(createInput({ ...scenario, components: [], databases: [] }, projectDir));
      const [first, ...rest] = scenario.databases;
      await addDatabase(first!.type, first!.name, { projectRoot: projectDir });
      const spec = await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8');

      // §6.4 no-op guard: a scenario with nothing after its first database refuses nothing.
      expect(rest.length).toBeGreaterThan(0);
      for (const db of rest) {
        await expect(addDatabase(db.type, db.name, { projectRoot: projectDir })).rejects.toThrow(
          scenario.addRefusal,
        );
        expect(existsSync(path.join(projectDir, resolveDatabasePath(db.type, db.name)))).toBe(false);
      }
      expect(await readFile(path.join(projectDir, '.gco.spec.json'), 'utf-8')).toBe(spec);
    });
  }
});
