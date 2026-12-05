import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { workerRole, type Component, type WorkerRole } from '../engine/template.js';
import { templateDestPath } from './template-path.js';
import { TEMPLATES_DIR } from './templates-dir.js';

/**
 * One layer of a component's templates: a directory under `templates/components/<type>/`. A later layer adds
 * files, and replaces an earlier layer's file only where `replaces` names its path.
 */
export interface TemplateLayer {
  dir: string;
  /** Template paths this layer ships in place of an earlier layer's file that scaffolds to the same path. */
  replaces?: readonly string[];
  /** The part this layer is: a component takes it only when it takes the part (`takesI18n`). */
  part?: 'i18n';
  /** The role this layer serves: a component takes it only in that role (`workerRole`). Missing: every role. */
  role?: WorkerRole;
}

/** The role a component takes and the parts it takes, each layer's `role` and `part`. */
export interface ComponentParts {
  role: WorkerRole;
  i18n: boolean;
}

/**
 * The component types whose templates are layered, and their layers in composition order: the base, the role
 * overlays, then each part, which a component takes only when it takes the part. A component takes the overlay of its
 * role alone: an HTTP worker `http/`, a host `durable-object/`, which both write the entry and so never compose as one
 * chain. A worker takes the `i18n` part when it opts in to i18n, by role: an HTTP worker `i18n/http/`, locale
 * negotiation and the localized-message hook that replaces the HTTP role's no-op one; a host `i18n/durable-object/`,
 * a renderer its caller names the language to. What both roles share (the catalogs' sync step, env vars, `ASSETS`
 * entry and packages) the base renders for a worker that takes the part. A type not listed keeps its templates directly in `templates/components/<type>/`.
 */
export const COMPONENT_LAYERS: Readonly<Partial<Record<Component['type'], readonly TemplateLayer[]>>> = {
  worker: [
    { dir: 'base' },
    { dir: 'http', role: 'http' },
    { dir: 'durable-object', role: 'durable-object' },
    { dir: 'i18n/http', part: 'i18n', role: 'http', replaces: ['src/i18n-message.ts'] },
    { dir: 'i18n/durable-object', part: 'i18n', role: 'durable-object' },
  ],
};

/** An HTTP worker with every part: the composed tree a layer-blind reader reads. */
export const ALL_PARTS: ComponentParts = { role: 'http', i18n: true };

/** Whether `component` takes the i18n part: a worker whose manifest entry records `"i18n": true`. */
export function takesI18n(component: Pick<Component, 'type' | 'i18n'>): boolean {
  return component.type === 'worker' && component.i18n === true;
}

/** The role and the parts `component` takes. */
export function componentParts(component: Pick<Component, 'type' | 'i18n' | 'role'>): ComponentParts {
  return { role: workerRole(component), i18n: takesI18n(component) };
}

/** `layers` without each layer of a role other than `parts.role`, or of a part `parts` does not take. */
export function selectLayers(layers: readonly TemplateLayer[], parts: ComponentParts): TemplateLayer[] {
  return layers.filter(
    (layer) => (layer.role === undefined || layer.role === parts.role) && (layer.part === undefined || parts[layer.part]),
  );
}

/**
 * The layers a component composes up to and including `layers[index]`, as a component that takes it does: the
 * role-free layers before it, and those of its role when it has one. A role-free layer composes with the role-free
 * layers alone, which every role takes.
 */
export function layerChain(layers: readonly TemplateLayer[], index: number): TemplateLayer[] {
  const { role } = layers[index]!;
  return layers.slice(0, index + 1).filter((layer) => layer.role === undefined || layer.role === role);
}

/** The prettier ignore file: the formatting gate reads every layer under the base layer's copy. */
const PRETTIER_IGNORE = '.prettierignore';

/** Every file under `dir`, as `/`-separated paths relative to it, sorted. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(rel: string): Promise<void> {
    for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(entryRel);
      else out.push(entryRel);
    }
  }
  await walk('');
  return out.sort();
}

/**
 * Compose `layers` under `root` into one tree: each template path mapped to the layer file that supplies it, in
 * path order. Two layers overlap when their files scaffold to one path (`templateDestPath`), so `x.ts.eta` overlaps
 * `x.ts`. Throws when two layers overlap and the later does not declare its file in `replaces`, when a `replaces`
 * entry names a file the layer does not ship or that overlaps nothing earlier, and when a layer other than the
 * first ships a `.prettierignore`.
 */
export async function composeLayers(root: string, layers: readonly TemplateLayer[]): Promise<Map<string, string>> {
  const owner = new Map<string, { layer: string; rel: string }>();
  const files = new Map<string, string>();
  for (const [index, layer] of layers.entries()) {
    const layerDir = path.join(root, layer.dir);
    if (!existsSync(layerDir)) throw new Error(`Template layer "${layer.dir}" has no directory: ${layerDir}.`);
    const shipped = await filesUnder(layerDir);
    const replaces = new Set(layer.replaces ?? []);
    for (const rel of replaces) {
      if (!shipped.includes(rel)) {
        throw new Error(`Template layer "${layer.dir}" declares it replaces "${rel}", which it does not ship.`);
      }
      if (!owner.has(templateDestPath(rel))) {
        throw new Error(`Template layer "${layer.dir}" declares it replaces "${rel}", which no earlier layer writes.`);
      }
    }
    for (const rel of shipped) {
      const dest = templateDestPath(rel);
      if (index > 0 && path.posix.basename(dest) === PRETTIER_IGNORE) {
        throw new Error(
          `Template layer "${layer.dir}" ships "${rel}": ${PRETTIER_IGNORE} belongs to the base layer only, ` +
            'which the formatting gate reads for every layer.',
        );
      }
      const earlier = owner.get(dest);
      if (earlier !== undefined) {
        if (!replaces.has(rel)) {
          throw new Error(
            `Scaffold path "${dest}" is written by layers "${earlier.layer}" and "${layer.dir}" ` +
              `(as "${earlier.rel}" and "${rel}"): declare "${rel}" in "${layer.dir}"'s replaces, or remove one.`,
          );
        }
        files.delete(earlier.rel);
      }
      owner.set(dest, { layer: layer.dir, rel });
      files.set(rel, path.join(layerDir, rel));
    }
  }
  return new Map([...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * A component type's composed templates with the parts `parts` takes (every part when omitted): each
 * component-relative template path mapped to its file.
 */
export async function componentTemplateFiles(
  type: Component['type'],
  parts: ComponentParts = ALL_PARTS,
): Promise<Map<string, string>> {
  const typeDir = path.join(TEMPLATES_DIR, 'components', type);
  const layers = COMPONENT_LAYERS[type];
  if (layers === undefined) {
    return new Map((await filesUnder(typeDir)).map((rel) => [rel, path.join(typeDir, rel)]));
  }
  return composeLayers(typeDir, selectLayers(layers, parts));
}
