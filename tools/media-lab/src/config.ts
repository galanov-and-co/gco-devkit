/**
 * `run.config.ts` — the types (step 2.1) and the runtime loader with its
 * load-time refusals (step 2.2), per contract.md §2.
 *
 * The config is the only file edited between runs, so every check it can carry
 * happens **at load**, before a cross-product exists and long before a call is
 * made. Three of the contract's named codes are checked here — `E_ENDPOINT_UNKNOWN`,
 * `E_PARAM_COLLISION` and `E_CAP_OVERRIDE_INVALID` — and the three that need the
 * whole cross-product (`E_KEY_COLLISION`, `E_CAP_UNKNOWN`, `E_CAP_EXCEEDED`)
 * belong to Phase 3's runner, which already has `validateReferenceCaps` for it.
 *
 * **A structurally invalid config refuses with `E_CONFIG_INVALID`** — contract
 * §1's row for "a `run.config.ts` loads but is not a structurally valid
 * `RunConfig` per §2", which covers no default export, a non-integer `order`, a
 * role outside the closed enum, `replicates: 0`, a duplicated `arm.id` or
 * `subject.id`, and an `arm.id`, `subject.id` or `endpoint` over §2's 64-byte
 * cap. The message names the offending field, and the duplicated id or the
 * over-long value where that is the cause. It is deliberately **not** a
 * fourteenth named code: §1's table is closed at thirteen, and every one of these
 * is the same fault — a config that loads but is not a structurally valid
 * `RunConfig` per §2.
 *
 * `E_NO_STUDY` keeps its own, correct meaning here and nothing else: the
 * resolved directory carries no `run.config.ts` at all. An earlier draft reused
 * it for structural invalidity too, which misreported — the study exists, and
 * the remedy is to fix the config rather than to point `--study` elsewhere.
 */

import { Buffer } from 'node:buffer';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { requireDescriptor, resolveReferenceCap } from './endpoints.js';
import { MediaLabError } from './errors.js';
import { isRecord } from './internal.js';
import { REFERENCE_ROLES } from './types.js';
import type { EndpointDescriptor, ReferenceRole } from './types.js';

/** The one filename a study directory must carry (contract §1). */
export const CONFIG_FILE_NAME = 'run.config.ts';

/**
 * `output_format` is not a user param (contract §2): `fal.ts` sets it from
 * `descriptor.outputFormat`, and a config setting it would make the stored
 * object's extension disagree with the descriptor and turn the magic-byte check
 * into a permanent cache miss.
 */
export const FORBIDDEN_PARAM_KEY = 'output_format';

/**
 * Contract §2's cap on `arm.id`, `subject.id` and `endpoint`, refused at load
 * with `E_CONFIG_INVALID`.
 *
 * **Why it exists is §6, not tidiness.** A manifest record is capped at 64 KB
 * and a record that would exceed it is *reduced* — never elided, never
 * truncated — by dropping `prompt`, `params` and `referenceHashes`, and §6
 * declares that droppable list exhaustive. `endpoint`, `armId` and `subjectId`
 * are the only remaining unbounded strings on the un-droppable side, so without
 * a cap one pathological id yields a record that is irreducibly over the
 * ceiling: nothing left to drop, and no behaviour defined for it. §6 says so
 * outright — "a record that is irreducibly over 64 KB cannot arise, because §2
 * caps `arm.id`, `subject.id` and `endpoint` at 64 UTF-8 bytes each at config
 * load". Making the state unreachable at the config boundary is the only answer
 * §6 leaves available.
 *
 * **The measure is UTF-8 bytes, and that choice is load-bearing.** §2 says "64
 * characters"; JavaScript offers three readings of that word and they disagree
 * on astral-plane input — `'𝄞'.length` is 2 UTF-16 code units, one code point,
 * and four UTF-8 bytes. Only the byte count is denominated in the same unit as
 * the guarantee it is here to deliver: §6's ceiling is *bytes in a JSON record*.
 * Under `.length` a 64-code-unit id can weigh 256 bytes — four times what a
 * reader budgeting for the record would assume — and it would also refuse an id
 * of 33 emoji that any human counts as 33 characters. Under a code-point
 * measure the byte bound is given up entirely. For the ASCII ids and endpoints
 * every real study writes, all three measures coincide exactly, so the choice
 * costs nothing and buys the one case where it matters.
 *
 * The cap is not a threshold anyone may tune: §6's arithmetic depends on it.
 */
export const MAX_CONFIG_ID_BYTES = 64;

/** The `run.config.ts` inside a resolved study directory. */
export function runConfigPath(studyDir: string): string {
  return path.join(studyDir, CONFIG_FILE_NAME);
}

/**
 * One reference image, labelled by role and sequenced by an explicit `order`
 * (contract §2). `order` — not role priority — fixes the sent sequence, because
 * the first study's prompts fix an *indexed* contract ("image 3 must be the
 * profile") that a priority enum cannot express.
 *
 * `referenceHashes` is ordered as sent and is part of `requestKey`, so changing
 * `order` changes the key. That is intended.
 */
export interface ConfigReference {
  /** Study-relative path, e.g. `in/S1/face-front.png`. */
  file: string;
  role: ReferenceRole;
  /** An integer. Sorted ascending; ties broken by declaration order. */
  order: number;
}

/** One arm — an endpoint and its knobs (contract §2's value-home convention). */
export interface ArmConfig {
  /** A label. Excluded from `requestKey`; two arms differing only by id are refused by contract §5's collision rule. */
  id: string;
  /** Must match an `EndpointDescriptor.id`, or the load fails `E_ENDPOINT_UNKNOWN`. */
  endpoint: string;
  params?: Record<string, unknown>;
  /**
   * A cap the vendor does not publish, supplied by the study that measured the
   * mix. Valid **only** where `descriptor.referenceCap` is `'unknown'`, where it
   * suppresses `E_CAP_UNKNOWN` and becomes the value `E_CAP_EXCEEDED` compares
   * against. It can never raise a published cap (contract §2).
   */
  referenceCapOverride?: number;
}

/** One subject — the content side of the config (contract §2). */
export interface SubjectConfig {
  /** A label, like `arm.id`: excluded from `requestKey`. */
  id: string;
  references: readonly ConfigReference[];
  params?: Record<string, unknown>;
}

/**
 * The prompt builder. An arbitrary closure, which is why the value-home rule is
 * a convention rather than a check — "reads a value outside its home" is
 * undecidable for a function (contract §2).
 */
export type PromptBuilder = (subject: SubjectConfig, arm: ArmConfig) => string;

/** The default export of a study's `run.config.ts` (contract §2). */
export interface RunConfig {
  arms: readonly ArmConfig[];
  subjects: readonly SubjectConfig[];
  /** References every subject carries — merged with the subject's own and sorted by `order`. */
  sharedReferences?: readonly ConfigReference[];
  prompt: PromptBuilder;
  /** How many replicates to ensure exist. Indices start at 0 (contract §1). */
  replicates: number;
}

/** One arm with its descriptor resolved and its cap settled. */
export interface ResolvedArm {
  arm: ArmConfig;
  descriptor: EndpointDescriptor;
  /**
   * The cap the cross-product check measures against: the descriptor's
   * published cap, or the arm's override where the descriptor publishes none.
   * Still `'unknown'` when neither exists — `E_CAP_UNKNOWN` is Phase 3's.
   */
  referenceCap: number | 'unknown';
}

/**
 * A validated config. Every load-time **refusal** has already fired, so nothing
 * downstream re-decides whether the config is loadable.
 *
 * It does **not** carry every value the checks produced. The descriptor and the
 * settled cap are here on `ResolvedArm`; the composed `params` are not.
 * `validateRunConfig` composes every (arm, subject) pair to surface
 * `E_PARAM_COLLISION` at load and discards the results, because keeping them
 * would mean a cross-product-shaped field on a shape that is otherwise the
 * config plus one entry per arm — and Phase 3 builds that cross-product anyway,
 * iterating subject → replicate → arm (contract §1). Phase 3 therefore calls
 * `resolveParams` again per cell to obtain the object it hashes and records;
 * the call is pure and cheap, and re-running it cannot fail on a config that
 * reached here.
 */
export interface ResolvedRunConfig {
  config: RunConfig;
  arms: readonly ResolvedArm[];
}

/**
 * The hashed and recorded `params` for one cell: `{...arm.params,
 * ...subject.params}`, shallow, subject last (contract §2). This composition —
 * not either side alone — is what `requestKey` hashes and what the manifest
 * records.
 *
 * Refuses with `E_PARAM_COLLISION` when a key is present on both sides, or when
 * either side sets `output_format`. Both are the *decidable* half of the
 * value-home rule, and both are checked at load.
 */
export function resolveParams(
  arm: ArmConfig,
  subject: SubjectConfig,
): Record<string, unknown> {
  const armParams = arm.params ?? {};
  const subjectParams = subject.params ?? {};

  for (const [side, params] of [
    [`arm '${arm.id}'`, armParams],
    [`subject '${subject.id}'`, subjectParams],
  ] as const) {
    if (Object.hasOwn(params, FORBIDDEN_PARAM_KEY)) {
      throw new MediaLabError(
        'E_PARAM_COLLISION',
        `${side} sets '${FORBIDDEN_PARAM_KEY}' in params. It is not a user param: the request carries it from the endpoint descriptor's outputFormat, and setting it here would make the stored object's extension disagree with the descriptor and every call for this arm a permanent cache miss.`,
      );
    }
  }

  const collisions = Object.keys(armParams).filter((key) => Object.hasOwn(subjectParams, key));
  if (collisions.length > 0) {
    throw new MediaLabError(
      'E_PARAM_COLLISION',
      `arm '${arm.id}' and subject '${subject.id}' both set ${collisions.map((key) => `'${key}'`).join(', ')} in params. The composition is shallow and subject-last, so one silently shadows the other; move the key to one side.`,
    );
  }

  return { ...armParams, ...subjectParams };
}

/**
 * Refuses a duplicated `id` among `arms` or among `subjects`, naming the id and
 * both positions.
 *
 * **Contract §2 mandates it**: "`arm.id` and `subject.id` must each be unique
 * within their own list", a duplicate failing at load with `E_CONFIG_INVALID`
 * naming the id. The two namespaces are independent — the check runs once per
 * list, so an arm and a subject may share an id.
 *
 * §2 also records why nothing else in the design can catch it. §5's collision
 * rule fires only when two ***distinct*** `(armId, subjectId, replicate)`
 * triples hash identically. Two arms sharing an id **and** an endpoint produce
 * *equal* triples, so they are not distinct, `E_KEY_COLLISION` never fires, and
 * both cells resolve to one `requestKey` — one image rendered in two columns,
 * exactly the failure decisions.md §3 ("Labels are excluded, so identical arms
 * are refused at load") says the key design exists to prevent. Two arms sharing
 * an id but differing in endpoint or params are worse: the keys differ, nothing
 * collides, and the sheet silently folds two genuinely different arms into one
 * column keyed by `armId`. The same holds for a duplicated `subject.id`.
 *
 * It belongs at **load**, beside the other §2 refusals, and §2 says so: "it is
 * checked at load because it is a decidable property of the config; after the
 * cross-product the evidence has been erased." The code is `E_CONFIG_INVALID`,
 * §1's row for a config that is not a structurally valid `RunConfig` per §2 —
 * the same code this module already raises for every other structural refusal.
 */
function requireUniqueIds(items: readonly { id: string }[], where: 'arms' | 'subjects'): void {
  const firstIndexById = new Map<string, number>();

  for (const [index, item] of items.entries()) {
    const first = firstIndexById.get(item.id);
    if (first !== undefined) {
      throw new MediaLabError(
        'E_CONFIG_INVALID',
        `${where}[${String(first)}] and ${where}[${String(index)}] both use the id '${item.id}'. Ids must be unique: they label a column of the sheet, and they are excluded from requestKey — two entries sharing one id either collapse into a single column or, where the rest of the entry also matches, resolve to one cached object rendered twice.`,
      );
    }
    firstIndexById.set(item.id, index);
  }
}

interface CappedString {
  /** The string as the config wrote it. */
  value: string;
  /** Where it lives, in the config's own coordinates — e.g. `arms[2].endpoint`. */
  where: string;
}

/**
 * Refuses a string over contract §2's cap, naming the field, the value and the
 * limit. See {@link MAX_CONFIG_ID_BYTES} for why the cap exists and why it is
 * measured in UTF-8 bytes.
 *
 * The refusal prints the value in full rather than an elision. It is a terminal
 * exit-3 message about a string the config author typed, and the whole remedy
 * is to shorten *that* string — a message naming a field and a byte count but
 * not the offending text makes the reader go and count characters by hand.
 */
function requireWithinCap(field: CappedString): void {
  const bytes = Buffer.byteLength(field.value, 'utf8');
  if (bytes <= MAX_CONFIG_ID_BYTES) return;

  throw new MediaLabError(
    'E_CONFIG_INVALID',
    `${field.where} is '${field.value}', which is ${String(bytes)} UTF-8 bytes; contract §2 caps arm.id, subject.id and endpoint at ${String(MAX_CONFIG_ID_BYTES)}. The cap is what keeps a manifest record reducible: these three are the only unbounded strings §6 may not drop from a record over its 64 KB ceiling, so an unbounded id would produce a record with nothing left to drop and no defined behaviour.`,
  );
}

/**
 * Contract §2's 64-byte cap over the three strings it names, in config order.
 *
 * **It runs before the endpoint is looked up**, so an over-long *unknown*
 * endpoint refuses with `E_CONFIG_INVALID` rather than `E_ENDPOINT_UNKNOWN`.
 * Both statements are true of such a value, and the ordering picks which one
 * the operator reads. `E_ENDPOINT_UNKNOWN` names a table and invites the author
 * to look for a typo or a missing descriptor row — a remedy that cannot exist
 * here, because no endpoint of that length may ever be added. The cap names an
 * unconditional rule and the exact excess. It is also the check that needs
 * nothing but the config, where the table lookup needs the descriptor set, and
 * §2's other structural refusals all run before the table for the same reason.
 *
 * Nothing legitimate is masked by the ordering: the longest shipped descriptor
 * id is well inside the cap, so no valid endpoint can reach this refusal — a
 * property the test suite asserts against the descriptor table rather than
 * assuming.
 */
function requireCappedStrings(config: RunConfig): void {
  for (const [index, arm] of config.arms.entries()) {
    requireWithinCap({ value: arm.id, where: `arms[${String(index)}].id` });
    requireWithinCap({ value: arm.endpoint, where: `arms[${String(index)}].endpoint` });
  }

  for (const [index, subject] of config.subjects.entries()) {
    requireWithinCap({ value: subject.id, where: `subjects[${String(index)}].id` });
  }
}

/**
 * Runs contract §2's load-time checks over a whole config and returns it with
 * each arm's descriptor and cap resolved.
 *
 * `params` is composed for **every** (arm, subject) pair, so a collision on the
 * last pair fails as loudly as one on the first — the cross-product runs them
 * all, and finding out at cell 47 is finding out too late.
 */
export function validateRunConfig(config: RunConfig): ResolvedRunConfig {
  // The cap first: it is a property of one field on its own, where uniqueness
  // is a property of a pair and the descriptor lookup a property of the table.
  // Both this and `requireUniqueIds` raise `E_CONFIG_INVALID`, so their relative
  // order is not observable in the code — only in which message a config
  // breaking both rules gets, and the narrower one is the more useful.
  requireCappedStrings(config);
  requireUniqueIds(config.arms, 'arms');
  requireUniqueIds(config.subjects, 'subjects');

  const arms = config.arms.map((arm): ResolvedArm => {
    const descriptor = requireDescriptor(arm.endpoint);
    return {
      arm,
      descriptor,
      referenceCap: resolveReferenceCap({
        descriptor,
        referenceCapOverride: arm.referenceCapOverride,
        armId: arm.id,
      }),
    };
  });

  for (const { arm } of arms) {
    for (const subject of config.subjects) resolveParams(arm, subject);
  }

  return { config, arms };
}

export interface LoadRunConfigOptions {
  /**
   * Overrides the `tsx` importer. The default transpiles the study's TypeScript
   * in-process; a caller with its own module already in hand (a test, a future
   * `--dry-run` fixture) supplies it here rather than writing a file.
   */
  importModule?: (url: string) => Promise<unknown>;
}

/**
 * Loads and validates a study's `run.config.ts` (contract §2).
 *
 * `tsx` does the transpile — the study lives in another repository, has no
 * dependency on this private tool, and imports `RunConfig` as a **type** by
 * relative path, so nothing needs `dist/` to exist at load time: the type import
 * is erased before execution. `tsx` is imported dynamically so that consuming
 * the type barrel does not drag a transpiler into a process that only wanted the
 * types.
 *
 * `studyDir` is already resolved: contract §1's `--study` → `$MEDIA_LAB_STUDY` →
 * cwd order is the CLI's, and Phase 3 owns it. What this function owns is the
 * `E_NO_STUDY` refusal when the resolved directory carries no `run.config.ts`.
 */
export async function loadRunConfig(
  studyDir: string,
  options: LoadRunConfigOptions = {},
): Promise<ResolvedRunConfig> {
  const file = runConfigPath(studyDir);
  if (!existsSync(file)) {
    throw new MediaLabError(
      'E_NO_STUDY',
      `no ${CONFIG_FILE_NAME} at ${studyDir}. A study directory is the one holding ${CONFIG_FILE_NAME}; pass --study DIR, set $MEDIA_LAB_STUDY, or run from inside it.`,
    );
  }

  const importModule = options.importModule ?? tsxImport;
  const loaded = await importModule(pathToFileURL(file).href);
  return validateRunConfig(narrowRunConfig(loaded, file));
}

/** Transpiles and imports one TypeScript module with `tsx` (contract §2). */
async function tsxImport(url: string): Promise<unknown> {
  const { tsImport } = await import('tsx/esm/api');
  return (await tsImport(url, import.meta.url)) as unknown;
}

/** A structural refusal — see this module's header for why the code is `E_CONFIG_INVALID`. */
function invalid(file: string, detail: string): MediaLabError {
  return new MediaLabError(
    'E_CONFIG_INVALID',
    `${file} does not export a valid RunConfig: ${detail}. See contract §2 for the shape.`,
  );
}

function requireString(value: unknown, file: string, where: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalid(file, `${where} must be a non-empty string`);
  }
  return value;
}

function requireArray(value: unknown, file: string, where: string): readonly unknown[] {
  if (!Array.isArray(value)) throw invalid(file, `${where} must be an array`);
  return value;
}

function narrowReference(value: unknown, file: string, where: string): ConfigReference {
  if (!isRecord(value)) throw invalid(file, `${where} must be an object`);

  const role = value['role'];
  if (typeof role !== 'string' || !(REFERENCE_ROLES as readonly string[]).includes(role)) {
    throw invalid(
      file,
      `${where}.role is ${JSON.stringify(role)}; it must be one of ${REFERENCE_ROLES.join(', ')}`,
    );
  }

  const order = value['order'];
  if (typeof order !== 'number' || !Number.isInteger(order)) {
    throw invalid(file, `${where}.order is ${JSON.stringify(order)}; it must be an integer`);
  }

  return {
    file: requireString(value['file'], file, `${where}.file`),
    role: role as ReferenceRole,
    order,
  };
}

function narrowParams(value: unknown, file: string, where: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalid(file, `${where} must be an object`);
  return value;
}

function narrowArm(value: unknown, file: string, index: number): ArmConfig {
  const where = `arms[${String(index)}]`;
  if (!isRecord(value)) throw invalid(file, `${where} must be an object`);

  const override = value['referenceCapOverride'];
  if (override !== undefined && typeof override !== 'number') {
    throw invalid(file, `${where}.referenceCapOverride must be a number when present`);
  }

  const arm: ArmConfig = {
    id: requireString(value['id'], file, `${where}.id`),
    endpoint: requireString(value['endpoint'], file, `${where}.endpoint`),
  };
  const params = narrowParams(value['params'], file, `${where}.params`);
  if (params !== undefined) arm.params = params;
  if (override !== undefined) arm.referenceCapOverride = override;
  return arm;
}

function narrowSubject(value: unknown, file: string, index: number): SubjectConfig {
  const where = `subjects[${String(index)}]`;
  if (!isRecord(value)) throw invalid(file, `${where} must be an object`);

  const subject: SubjectConfig = {
    id: requireString(value['id'], file, `${where}.id`),
    references: requireArray(value['references'], file, `${where}.references`).map(
      (reference, at) => narrowReference(reference, file, `${where}.references[${String(at)}]`),
    ),
  };
  const params = narrowParams(value['params'], file, `${where}.params`);
  if (params !== undefined) subject.params = params;
  return subject;
}

/**
 * The config object out of a loaded module namespace, through the CJS/ESM
 * interop seam.
 *
 * `tsx` picks the output format from the study file's own context — the nearest
 * `package.json` `type` — and a study directory in a repository that is not
 * `"type": "module"` transpiles to CJS. Node then exposes `module.exports` as
 * the namespace's `default`, so `export default {…}` arrives as
 * `namespace.default.default`. Both shapes are the same source file and both
 * must load, or whether a study works depends on a `package.json` field in a
 * repository this tool is not a dependency of.
 *
 * **Contract §2: this is deliberate and must not be "fixed" away.** The study's
 * transpiled module format is not this tool's to choose; the field lives
 * outside its control, so accepting both shapes is the requirement rather than
 * a workaround to be tidied into one branch.
 *
 * The unwrap is bounded to one hop and only where the outer value carries a
 * `default` and no `prompt` of its own, so a config that legitimately holds a
 * `default` key is never mistaken for the interop wrapper.
 */
function readDefaultExport(module: unknown, file: string): Record<string, unknown> {
  if (!isRecord(module) || !Object.hasOwn(module, 'default')) {
    throw invalid(file, 'it has no default export');
  }
  const outer = module['default'];
  if (!isRecord(outer)) throw invalid(file, 'its default export must be an object');
  if (Object.hasOwn(outer, 'default') && !Object.hasOwn(outer, 'prompt')) {
    const inner = outer['default'];
    if (!isRecord(inner)) throw invalid(file, 'its default export must be an object');
    return inner;
  }
  return outer;
}

/**
 * Narrows an untrusted module namespace to a `RunConfig`. The config is
 * arbitrary TypeScript written by hand between runs, so nothing about its shape
 * is guaranteed by the time it reaches here — the `satisfies RunConfig` in the
 * study's own file is checked by *its* editor, not by this process.
 */
function narrowRunConfig(module: unknown, file: string): RunConfig {
  const value = readDefaultExport(module, file);

  const prompt = value['prompt'];
  if (typeof prompt !== 'function') throw invalid(file, 'prompt must be a function');

  // Contract §2's minimum axis lengths — `arms.length >= 1`,
  // `subjects.length >= 1`, `replicates >= 1` — are contract, not a choice made
  // here. A study with no subject axis is expressed as **one subject carrying
  // no references**, never as an empty list, which is what keeps
  // `prompt(subject, arm)`'s signature total; an empty `references` array is
  // therefore valid and is not refused below.
  const replicates = value['replicates'];
  if (typeof replicates !== 'number' || !Number.isInteger(replicates) || replicates < 1) {
    throw invalid(
      file,
      `replicates is ${JSON.stringify(replicates)}; it must be a positive integer`,
    );
  }

  const arms = requireArray(value['arms'], file, 'arms').map((arm, index) =>
    narrowArm(arm, file, index),
  );
  if (arms.length === 0) throw invalid(file, 'arms must carry at least one arm');

  const subjects = requireArray(value['subjects'], file, 'subjects').map((subject, index) =>
    narrowSubject(subject, file, index),
  );
  if (subjects.length === 0) throw invalid(file, 'subjects must carry at least one subject');

  const config: RunConfig = {
    arms,
    subjects,
    prompt: prompt as PromptBuilder,
    replicates,
  };

  const shared = value['sharedReferences'];
  if (shared !== undefined) {
    config.sharedReferences = requireArray(shared, file, 'sharedReferences').map(
      (reference, index) => narrowReference(reference, file, `sharedReferences[${String(index)}]`),
    );
  }

  return config;
}
