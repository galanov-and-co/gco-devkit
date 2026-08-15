import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CONFIG_FILE_NAME,
  FORBIDDEN_PARAM_KEY,
  loadRunConfig,
  resolveParams,
  runConfigPath,
  validateRunConfig,
} from '../src/config.js';
import type { ArmConfig, RunConfig, SubjectConfig } from '../src/config.js';
import { ENDPOINT_DESCRIPTORS } from '../src/endpoints.js';
import { ExitCode, isMediaLabError } from '../src/errors.js';
import type { MediaLabError } from '../src/errors.js';
import { REFERENCE_ROLES } from '../src/types.js';

/**
 * Contract §2 fixes the config shape; these tests state it independently rather
 * than reading it back out of the module under test. Nothing here touches the
 * network, a credential or the provider — the whole unit is pure functions over
 * a file plus one `tsx` transpile.
 */

/** An endpoint whose descriptor publishes a cap (16), per contract §8. */
const PUBLISHED_CAP_ENDPOINT = 'openai/gpt-image-2/edit';
/** An endpoint whose descriptor's cap is `'unknown'`, per contract §8. */
const UNKNOWN_CAP_ENDPOINT = 'fal-ai/nano-banana-pro/edit';

function arm(overrides: Partial<ArmConfig> = {}): ArmConfig {
  return { id: 'A1', endpoint: PUBLISHED_CAP_ENDPOINT, ...overrides };
}

function subject(overrides: Partial<SubjectConfig> = {}): SubjectConfig {
  return {
    id: 'S1',
    references: [{ file: 'in/S1/face-front.png', role: 'photo', order: 1 }],
    ...overrides,
  };
}

function config(overrides: Partial<RunConfig> = {}): RunConfig {
  return {
    arms: [arm()],
    subjects: [subject()],
    prompt: (s, a): string => `${s.id} on ${a.id}`,
    replicates: 4,
    ...overrides,
  };
}

/** Runs `run` and returns the `MediaLabError` it threw, failing if it did not. */
function refusal(run: () => unknown): MediaLabError {
  try {
    run();
  } catch (error) {
    if (isMediaLabError(error)) return error;
    throw error;
  }
  throw new Error('expected a MediaLabError, but nothing was thrown');
}

/** The async form of `refusal`, for the loader. */
async function asyncRefusal(run: () => Promise<unknown>): Promise<MediaLabError> {
  try {
    await run();
  } catch (error) {
    if (isMediaLabError(error)) return error;
    throw error;
  }
  throw new Error('expected a MediaLabError, but nothing was thrown');
}

describe('the RunConfig shape (step 2.1)', () => {
  it('accepts contract §2’s worked example, resolving each arm’s descriptor', () => {
    const resolved = validateRunConfig(
      config({
        arms: [{ id: 'gpt-image-2', endpoint: PUBLISHED_CAP_ENDPOINT, params: { quality: 'high' } }],
        subjects: [
          {
            id: 'S1',
            references: [
              { file: 'in/S1/face-front.png', role: 'photo', order: 1 },
              { file: 'in/S1/face-profile.png', role: 'photo', order: 3 },
            ],
            params: { name: 'Ada' },
          },
        ],
        sharedReferences: [{ file: 'in/style/plate-1.png', role: 'plate', order: 7 }],
        replicates: 4,
      }),
    );

    expect(resolved.arms).toHaveLength(1);
    expect(resolved.arms[0]?.descriptor.id).toBe(PUBLISHED_CAP_ENDPOINT);
    expect(resolved.arms[0]?.referenceCap).toBe(16);
    expect(resolved.config.replicates).toBe(4);
    expect(resolved.config.sharedReferences?.[0]?.order).toBe(7);
  });

  it('labels a reference with any role in the closed enum and sequences it by order', () => {
    const references = REFERENCE_ROLES.map((role, index) => ({
      file: `in/S1/${role}.png`,
      role,
      order: index + 1,
    }));

    const resolved = validateRunConfig(config({ subjects: [subject({ references })] }));

    expect(resolved.config.subjects[0]?.references.map((r) => r.role)).toEqual([
      ...REFERENCE_ROLES,
    ]);
  });
});

describe('params composition (step 2.2, contract §2)', () => {
  it('composes a non-colliding merge subject-over-arm, and that is what gets hashed', () => {
    const a = arm({ params: { quality: 'high', guidance: 3 } });
    const s = subject({ params: { name: 'Ada', seedNote: 'x' } });

    const composed = resolveParams(a, s);

    // Shallow and subject-last: every key from both sides, nothing invented,
    // nothing dropped. This object — not either side alone — is what contract
    // §5 hashes as `params` and what contract §6 records.
    expect(composed).toEqual({ quality: 'high', guidance: 3, name: 'Ada', seedNote: 'x' });
    // Subject-last is structural, not observable as a winner: a key on both
    // sides is refused before the merge (see E_PARAM_COLLISION below), so the
    // composition is always the disjoint union.
    expect(Object.keys(composed)).toEqual(['quality', 'guidance', 'name', 'seedNote']);
  });

  it('is the same object the loader validated, so the key hashes what the config resolved', () => {
    const a = arm({ params: { quality: 'high' } });
    const s = subject({ params: { name: 'Ada' } });
    const resolved = validateRunConfig(config({ arms: [a], subjects: [s] }));

    const armed = resolved.arms[0]?.arm;
    const subjected = resolved.config.subjects[0];
    expect(armed).toBeDefined();
    expect(subjected).toBeDefined();
    expect(resolveParams(armed as ArmConfig, subjected as SubjectConfig)).toEqual({
      quality: 'high',
      name: 'Ada',
    });
  });

  it('treats a missing params on either side as empty rather than undefined', () => {
    expect(resolveParams(arm(), subject())).toEqual({});
    expect(resolveParams(arm({ params: { quality: 'high' } }), subject())).toEqual({
      quality: 'high',
    });
    expect(resolveParams(arm(), subject({ params: { name: 'Ada' } }))).toEqual({ name: 'Ada' });
  });
});

describe('load-time refusals (step 2.2, contract §1)', () => {
  it('refuses an unknown endpoint with E_ENDPOINT_UNKNOWN', () => {
    const error = refusal(() =>
      validateRunConfig(config({ arms: [arm({ endpoint: 'openai/not-a-model/edit' })] })),
    );

    expect(error.code).toBe('E_ENDPOINT_UNKNOWN');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('openai/not-a-model/edit');
  });

  it('refuses a params key present on both the arm and the subject with E_PARAM_COLLISION', () => {
    const error = refusal(() =>
      validateRunConfig(
        config({
          arms: [arm({ params: { guidance: 3 } })],
          subjects: [subject({ params: { guidance: 7 } })],
        }),
      ),
    );

    expect(error.code).toBe('E_PARAM_COLLISION');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('guidance');
    expect(error.message).toContain('A1');
    expect(error.message).toContain('S1');
  });

  it('refuses an output_format key on the arm with E_PARAM_COLLISION', () => {
    const error = refusal(() =>
      validateRunConfig(config({ arms: [arm({ params: { [FORBIDDEN_PARAM_KEY]: 'jpeg' } })] })),
    );

    expect(error.code).toBe('E_PARAM_COLLISION');
    expect(error.message).toContain(FORBIDDEN_PARAM_KEY);
  });

  it('refuses an output_format key on the subject with E_PARAM_COLLISION', () => {
    const error = refusal(() =>
      validateRunConfig(config({ subjects: [subject({ params: { output_format: 'png' } })] })),
    );

    expect(error.code).toBe('E_PARAM_COLLISION');
    expect(error.message).toContain(FORBIDDEN_PARAM_KEY);
  });

  it('refuses a referenceCapOverride on an arm whose descriptor publishes a cap', () => {
    const error = refusal(() =>
      validateRunConfig(
        config({ arms: [arm({ endpoint: PUBLISHED_CAP_ENDPOINT, referenceCapOverride: 32 })] }),
      ),
    );

    expect(error.code).toBe('E_CAP_OVERRIDE_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('A1');
    expect(error.message).toContain('16');
  });

  it('makes an override on an unknown cap the value E_CAP_EXCEEDED compares against', () => {
    const resolved = validateRunConfig(
      config({
        arms: [arm({ id: 'nano', endpoint: UNKNOWN_CAP_ENDPOINT, referenceCapOverride: 9 })],
      }),
    );

    // The descriptor still publishes nothing; the arm supplies the number the
    // cross-product check measures against (contract §2, §8).
    expect(resolved.arms[0]?.descriptor.referenceCap).toBe('unknown');
    expect(resolved.arms[0]?.referenceCap).toBe(9);
  });

  it('leaves an unknown cap unknown when the arm supplies no override', () => {
    const resolved = validateRunConfig(
      config({ arms: [arm({ id: 'nano', endpoint: UNKNOWN_CAP_ENDPOINT })] }),
    );

    expect(resolved.arms[0]?.referenceCap).toBe('unknown');
  });

  /**
   * Contract §2: "`arm.id` and `subject.id` must each be unique within their
   * own list", a duplicate failing at load with `E_CONFIG_INVALID` naming the
   * id, over two independent namespaces. The tests below pin the case §5's
   * collision rule cannot reach — §2's own argument for the requirement: two
   * arms sharing an id and an endpoint produce *equal* triples, so they are not
   * "two distinct triples" and `E_KEY_COLLISION` never fires.
   */
  it('refuses a duplicate arm.id with E_CONFIG_INVALID, naming the id and both positions', () => {
    const error = refusal(() =>
      validateRunConfig(
        config({
          arms: [
            arm({ id: 'A1' }),
            arm({ id: 'A2' }),
            arm({ id: 'A1', params: { quality: 'high' } }),
          ],
        }),
      ),
    );

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain("'A1'");
    expect(error.message).toContain('arms[0]');
    expect(error.message).toContain('arms[2]');
  });

  it('refuses two arms that are identical, which contract §5’s collision rule cannot catch', () => {
    // Same id *and* same endpoint: the (armId, subjectId, replicate) triples are
    // equal rather than distinct, so E_KEY_COLLISION never fires and both cells
    // resolve to one requestKey — one image rendered in two columns.
    const error = refusal(() =>
      validateRunConfig(config({ arms: [arm({ id: 'A1' }), arm({ id: 'A1' })] })),
    );

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.message).toContain("'A1'");
  });

  it('refuses a duplicate subject.id with E_CONFIG_INVALID, naming the id and both positions', () => {
    const error = refusal(() =>
      validateRunConfig(
        config({
          subjects: [
            subject({ id: 'S1' }),
            subject({ id: 'S2' }),
            subject({ id: 'S1', params: { name: 'Ada' } }),
          ],
        }),
      ),
    );

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain("'S1'");
    expect(error.message).toContain('subjects[0]');
    expect(error.message).toContain('subjects[2]');
  });

  it('accepts distinct ids across arms and subjects, including an id shared between the two lists', () => {
    // The two namespaces are separate: an arm called `X` and a subject called
    // `X` name different axes of the cross-product and never collapse.
    const resolved = validateRunConfig(
      config({
        arms: [arm({ id: 'X' }), arm({ id: 'Y' })],
        subjects: [subject({ id: 'X' }), subject({ id: 'Y' })],
      }),
    );

    expect(resolved.arms.map((a) => a.arm.id)).toEqual(['X', 'Y']);
    expect(resolved.config.subjects.map((s) => s.id)).toEqual(['X', 'Y']);
  });

  /**
   * Contract §2's 64-character cap on `arm.id`, `subject.id` and `endpoint`,
   * refused at load with `E_CONFIG_INVALID`. §6 is the reason it exists: those
   * three are the only unbounded strings §6 declares un-droppable from a
   * manifest record, so without the cap a pathological id produces a record
   * that is over 64 KB with nothing left to drop and no defined behaviour.
   *
   * The measure is **UTF-8 bytes**, because §6's constraint is bytes in a JSON
   * record. The boundary cases below are ASCII, where bytes, code points and
   * UTF-16 code units all coincide; the astral cases at the end are the ones
   * that tell the three apart.
   */
  const CAP = 64;
  /** A single astral code point: 1 code point, 2 UTF-16 code units, 4 UTF-8 bytes. */
  const ASTRAL = '𝄞';

  it.each([63, 64])('accepts an arm.id of %i characters', (length) => {
    const id = 'a'.repeat(length);

    const resolved = validateRunConfig(config({ arms: [arm({ id })] }));

    expect(resolved.arms[0]?.arm.id).toBe(id);
  });

  it.each([63, 64])('accepts a subject.id of %i characters', (length) => {
    const id = 's'.repeat(length);

    const resolved = validateRunConfig(config({ subjects: [subject({ id })] }));

    expect(resolved.config.subjects[0]?.id).toBe(id);
  });

  it.each([63, 64])('does not apply the cap to an endpoint of %i characters', (length) => {
    // No descriptor is anywhere near the cap, so a within-cap endpoint cannot
    // be a *valid* one — what this pins is that the cap stays silent below the
    // limit and the endpoint table is what answers instead.
    const endpoint = `openai/${'e'.repeat(length - 'openai/'.length)}`;
    expect(endpoint).toHaveLength(length);

    const error = refusal(() => validateRunConfig(config({ arms: [arm({ endpoint })] })));

    expect(error.code).toBe('E_ENDPOINT_UNKNOWN');
  });

  it('refuses an arm.id of 65 characters with E_CONFIG_INVALID, naming the field, the id and the limit', () => {
    const id = 'a'.repeat(CAP + 1);

    const error = refusal(() => validateRunConfig(config({ arms: [arm({ id })] })));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('arms[0].id');
    expect(error.message).toContain(id);
    expect(error.message).toContain('64');
  });

  it('refuses a subject.id of 65 characters with E_CONFIG_INVALID, naming the field, the id and the limit', () => {
    const id = 's'.repeat(CAP + 1);

    const error = refusal(() => validateRunConfig(config({ subjects: [subject({ id })] })));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('subjects[0].id');
    expect(error.message).toContain(id);
    expect(error.message).toContain('64');
  });

  it('refuses an endpoint of 65 characters with E_CONFIG_INVALID rather than E_ENDPOINT_UNKNOWN', () => {
    // The ordering is deliberate and this is the case that fixes it. Both
    // refusals are true of an over-long unknown endpoint, but only one is
    // actionable: `E_ENDPOINT_UNKNOWN` sends the author looking for a typo or a
    // missing descriptor row, when no endpoint of this length can ever be
    // added. The cap is also decidable from the config alone, without a table.
    const endpoint = `openai/${'e'.repeat(CAP + 1 - 'openai/'.length)}`;
    expect(endpoint).toHaveLength(CAP + 1);

    const error = refusal(() => validateRunConfig(config({ arms: [arm({ endpoint })] })));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('arms[0].endpoint');
    expect(error.message).toContain(endpoint);
    expect(error.message).toContain('64');
  });

  it('names the offending arm rather than the first, so a long id deep in the list is findable', () => {
    const id = 'z'.repeat(CAP + 1);

    const error = refusal(() =>
      validateRunConfig(config({ arms: [arm({ id: 'A1' }), arm({ id: 'A2' }), arm({ id })] })),
    );

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.message).toContain('arms[2].id');
    expect(error.message).toContain(id);
  });

  it('leaves every shipped descriptor id within the cap, so the cap can never refuse a valid endpoint', () => {
    for (const descriptor of ENDPOINT_DESCRIPTORS) {
      expect(Buffer.byteLength(descriptor.id, 'utf8')).toBeLessThanOrEqual(CAP);
    }
  });

  it('accepts an astral id of 64 UTF-8 bytes', () => {
    // 16 astral code points = 64 UTF-8 bytes: at the cap exactly, and accepted.
    const id = ASTRAL.repeat(16);
    expect(Buffer.byteLength(id, 'utf8')).toBe(CAP);

    const resolved = validateRunConfig(config({ arms: [arm({ id })] }));

    expect(resolved.arms[0]?.arm.id).toBe(id);
  });

  it('refuses an astral id of 68 UTF-8 bytes, which both other candidate measures would accept', () => {
    // 17 astral code points: 68 UTF-8 bytes (over), 17 code points (under), 34
    // UTF-16 code units (under). Only a byte measure refuses it, and bytes are
    // what §6's 64 KB record budget is denominated in — this test is what makes
    // the choice of measure load-bearing rather than incidental.
    const id = ASTRAL.repeat(17);
    expect([...id]).toHaveLength(17);
    expect(id).toHaveLength(34);
    expect(Buffer.byteLength(id, 'utf8')).toBe(68);

    const error = refusal(() => validateRunConfig(config({ subjects: [subject({ id })] })));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.message).toContain('68');
  });

  it('checks every arm and every subject, not just the first pair', () => {
    const error = refusal(() =>
      validateRunConfig(
        config({
          arms: [arm({ id: 'A1' }), arm({ id: 'A2', params: { guidance: 3 } })],
          subjects: [subject({ id: 'S1' }), subject({ id: 'S2', params: { guidance: 7 } })],
        }),
      ),
    );

    expect(error.code).toBe('E_PARAM_COLLISION');
    expect(error.message).toContain('A2');
    expect(error.message).toContain('S2');
  });
});

describe('loading run.config.ts with tsx (step 2.2, contract §2)', () => {
  let studyDir: string;

  beforeEach(() => {
    studyDir = mkdtempSync(path.join(tmpdir(), 'media-lab-config-'));
  });

  afterEach(() => {
    rmSync(studyDir, { recursive: true, force: true });
  });

  function writeConfig(body: string): void {
    writeFileSync(runConfigPath(studyDir), body, 'utf8');
  }

  /**
   * `tsx` picks CJS or ESM from the study file's nearest `package.json` `type`,
   * and a study lives in a repository this tool is not a dependency of — so both
   * outputs are real and the loader must read either.
   */
  function makeStudyModuleSystem(type: 'module' | 'commonjs'): void {
    writeFileSync(path.join(studyDir, 'package.json'), JSON.stringify({ type }), 'utf8');
  }

  const WORKED_EXAMPLE = `
      import type { RunConfig } from '../../../gco-devkit/tools/media-lab/dist/index.js'

      export default {
        arms: [{ id: 'gpt-image-2', endpoint: '${PUBLISHED_CAP_ENDPOINT}', params: { quality: 'high' } }],
        subjects: [
          { id: 'S1', references: [{ file: 'in/S1/face-front.png', role: 'photo', order: 1 }], params: { name: 'Ada' } },
        ],
        sharedReferences: [{ file: 'in/style/plate-1.png', role: 'plate', order: 7 }],
        prompt: (subject, arm) => \`a portrait of \${subject.params.name} on \${arm.id}\`,
        replicates: 4,
      } satisfies RunConfig
    `;

  it.each(['module', 'commonjs'] as const)(
    'loads the same study whether it transpiles to ESM or CJS (%s)',
    async (type) => {
      makeStudyModuleSystem(type);
      writeConfig(WORKED_EXAMPLE);

      const resolved = await loadRunConfig(studyDir);

      expect(resolved.arms[0]?.arm.id).toBe('gpt-image-2');
      expect(resolved.config.replicates).toBe(4);
    },
  );

  it('loads a TypeScript config, type-only import and all, and resolves its arms', async () => {
    // The type-only import is the form contract §2 fixes for a study in another
    // repository. It is erased before execution, so it resolves nothing at
    // runtime — which is why the loader needs no built `dist/` to read a study.
    writeConfig(`
      import type { RunConfig } from '../../../gco-devkit/tools/media-lab/dist/index.js'

      export default {
        arms: [{ id: 'gpt-image-2', endpoint: '${PUBLISHED_CAP_ENDPOINT}', params: { quality: 'high' } }],
        subjects: [
          { id: 'S1', references: [{ file: 'in/S1/face-front.png', role: 'photo', order: 1 }], params: { name: 'Ada' } },
        ],
        sharedReferences: [{ file: 'in/style/plate-1.png', role: 'plate', order: 7 }],
        prompt: (subject, arm) => \`a portrait of \${subject.params.name} on \${arm.id}\`,
        replicates: 4,
      } satisfies RunConfig
    `);

    const resolved = await loadRunConfig(studyDir);

    expect(resolved.arms[0]?.descriptor.id).toBe(PUBLISHED_CAP_ENDPOINT);
    expect(resolved.config.replicates).toBe(4);
    const first = resolved.config.subjects[0];
    expect(first).toBeDefined();
    expect(resolved.config.prompt(first as SubjectConfig, resolved.arms[0]?.arm as ArmConfig)).toBe(
      'a portrait of Ada on gpt-image-2',
    );
  });

  it('runs the load-time checks on what it loaded', async () => {
    writeConfig(`
      export default {
        arms: [{ id: 'A1', endpoint: 'openai/not-a-model/edit' }],
        subjects: [{ id: 'S1', references: [] }],
        prompt: () => 'x',
        replicates: 1,
      }
    `);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_ENDPOINT_UNKNOWN');
  });

  it('refuses a study directory with no run.config.ts with E_NO_STUDY', async () => {
    const error = await asyncRefusal(() => loadRunConfig(studyDir));

    expect(error.code).toBe('E_NO_STUDY');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain(CONFIG_FILE_NAME);
  });

  it('refuses a config with no default export rather than throwing a bare TypeError', async () => {
    makeStudyModuleSystem('module');
    writeConfig(`export const arms = []\n`);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('default');
  });

  it('refuses a config with no default export under CJS transpilation too', async () => {
    // Under CJS there is always a `module.exports`, so "no default export" is
    // not detectable as such — the refusal names the first missing field
    // instead, and is still a named exit 3 rather than a stack trace.
    makeStudyModuleSystem('commonjs');
    writeConfig(`export const arms = []\n`);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('valid RunConfig');
  });

  it('refuses a reference whose role is outside the closed enum', async () => {
    writeConfig(`
      export default {
        arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
        subjects: [{ id: 'S1', references: [{ file: 'in/S1/a.png', role: 'headshot', order: 1 }] }],
        prompt: () => 'x',
        replicates: 1,
      }
    `);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('headshot');
  });

  it('refuses a reference whose order is not an integer', async () => {
    writeConfig(`
      export default {
        arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
        subjects: [{ id: 'S1', references: [{ file: 'in/S1/a.png', role: 'photo', order: 1.5 }] }],
        prompt: () => 'x',
        replicates: 1,
      }
    `);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('order');
  });

  it('refuses a non-positive-integer replicates', async () => {
    writeConfig(`
      export default {
        arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
        subjects: [{ id: 'S1', references: [] }],
        prompt: () => 'x',
        replicates: 0,
      }
    `);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain('replicates');
  });

  /**
   * Contract §2: "A study with no subject axis — decisions.md §11's R1 row,
   * 'arms × replicates with no subjects' — is expressed as **one subject
   * carrying no references**, not as an empty list." So an empty `references`
   * array is a first-class config, not a degenerate one: the minimum axis
   * length that must hold is `subjects.length >= 1`, and nothing may refuse a
   * subject for carrying nothing.
   */
  it('loads a subjectless study — one subject carrying no references', async () => {
    writeConfig(`
      export default {
        arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
        subjects: [{ id: 'S1', references: [] }],
        prompt: (subject, arm) => \`plain \${arm.id}\`,
        replicates: 2,
      }
    `);

    const resolved = await loadRunConfig(studyDir);

    expect(resolved.config.subjects).toHaveLength(1);
    expect(resolved.config.subjects[0]?.references).toEqual([]);
    // The point of the shape: `prompt(subject, arm)` stays total.
    expect(
      resolved.config.prompt(
        resolved.config.subjects[0] as SubjectConfig,
        resolved.arms[0]?.arm as ArmConfig,
      ),
    ).toBe('plain A1');
  });

  /**
   * The other half of contract §2's minimum axis lengths — `arms.length >= 1`
   * and `subjects.length >= 1`. An empty axis is a config that resolves to no
   * cells at all, and §2 makes refusing it contract rather than a choice.
   */
  it.each([
    ['arms', `arms: [], subjects: [{ id: 'S1', references: [] }]`],
    ['subjects', `arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }], subjects: []`],
  ])('refuses an empty %s axis with E_CONFIG_INVALID', async (axis, axes) => {
    writeConfig(`
      export default {
        ${axes},
        prompt: () => 'x',
        replicates: 1,
      }
    `);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
    expect(error.message).toContain(axis);
  });

  it('names the study’s own file in the refusal, so the reader knows which config is wrong', async () => {
    writeConfig(`export default 42\n`);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));
    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.message).toContain(runConfigPath(studyDir));
  });

  // `E_NO_STUDY` means the resolved directory carries no `run.config.ts` at all,
  // and its remedy is to point `--study` elsewhere. A config that loads but is
  // not a `RunConfig` is a different failure with a different remedy, so it
  // carries `E_CONFIG_INVALID` — reusing `E_NO_STUDY` here would send the reader
  // looking for a directory that is already correct. One case per test, because
  // each needs its own study directory: the loader's module cache is keyed by
  // the file URL, so rewriting one path would serve the first config again.
  it.each([
    ['no default export', `export const arms = []\n`],
    ['a non-object default export', `export default 42\n`],
    [
      'a non-integer order',
      `export default {
         arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
         subjects: [{ id: 'S1', references: [{ file: 'in/S1/a.png', role: 'photo', order: 1.5 }] }],
         prompt: () => 'x',
         replicates: 1,
       }`,
    ],
    [
      'replicates: 0',
      `export default {
         arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
         subjects: [{ id: 'S1', references: [] }],
         prompt: () => 'x',
         replicates: 0,
       }`,
    ],
    [
      'an unknown role',
      `export default {
         arms: [{ id: 'A1', endpoint: '${PUBLISHED_CAP_ENDPOINT}' }],
         subjects: [{ id: 'S1', references: [{ file: 'in/S1/a.png', role: 'headshot', order: 1 }] }],
         prompt: () => 'x',
         replicates: 1,
       }`,
    ],
  ])('refuses %s with E_CONFIG_INVALID, never E_NO_STUDY', async (_case, source) => {
    makeStudyModuleSystem('module');
    writeConfig(source);

    const error = await asyncRefusal(() => loadRunConfig(studyDir));

    expect(error.code).toBe('E_CONFIG_INVALID');
    expect(error.exitCode).toBe(ExitCode.Refused);
  });
});
