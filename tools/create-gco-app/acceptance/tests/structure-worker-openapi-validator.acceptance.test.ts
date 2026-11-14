/** Render the project validator through both Worker creation paths. */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  cleanupDir,
  generateViaAdd,
  generateViaCreate,
  getScenario,
  workerDir,
  type GeneratedScaffold,
} from '../harness/index.js';

describe('structure — Worker OpenAPI validator create/add output [structure]', () => {
  const scaffolds: GeneratedScaffold[] = [];
  beforeAll(async () => {
    const scenario = getScenario('single-worker');
    scaffolds.push(await generateViaCreate(scenario));
    scaffolds.push(await generateViaAdd(scenario));
  }, 6 * 60_000);

  afterAll(async () => {
    for (const scaffold of scaffolds) await cleanupDir(scaffold.scenarioDir);
  });

  it('renders the same project hook for create and add', async () => {
    const sources = await Promise.all(scaffolds.map(async (scaffold) => {
      const file = path.join(
        scaffold.projectDir,
        workerDir('api'),
        'src/middleware/openapi-validator.ts',
      );
      return readFile(file, 'utf-8');
    }));
    expect(sources).toHaveLength(2);
    expect(sources[0]).toBe(sources[1]);
    // portfolio/rules/packages/openapi.md §10: the 422 is RequestValidationErrorResponse, never an ErrorEnvelope code.
    expect(sources[0]).toContain('validationErrorEnvelope(');
    expect(sources[0]).not.toContain('invalid_request');
    expect(sources[0]).toContain('_root');
    expect(sources[0]).not.toMatch(/^export \{ zValidator \} from '@hono\/zod-validator';/m);
  });
});
