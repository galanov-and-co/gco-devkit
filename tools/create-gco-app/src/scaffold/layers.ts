import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import type { Component } from '../engine/template.js';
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
}

/** The parts a component takes, each layer's `part`. */
export interface ComponentParts {
  i18n: boolean;
}

/**
 * The component types whose templates are layered, and their layers in composition order: the base, the role overlay,
 * then each part, which a component takes only when it takes the part. A worker takes the `http` role, and the `i18n`
 * part when it opts in to i18n; the part replaces the role's no-op localized-message hook. A type not listed keeps
 * its templates directly in `templates/components/<type>/`.
 */
export const COMPONENT_LAYERS: Readonly<Partial<Record<Component['type'], readonly TemplateLayer[]>>> = {
  worker: [{ dir: 'base' }, { dir: 'http' }, { dir: 'i18n', part: 'i18n', replaces: ['src/i18n-message.ts'] }],
};

/** Every part, taken: the whole composed tree. */
export const ALL_PARTS: ComponentParts = { i18n: true };

/** Whether `component` takes the i18n part: a worker whose manifest entry records `"i18n": true`. */
export function takesI18n(component: Pick<Component, 'type' | 'i18n'>): boolean {
  return component.type === 'worker' && component.i18n === true;
}

/** The parts `component` takes. */
export function componentParts(component: Pick<Component, 'type' | 'i18n'>): ComponentParts {
  return { i18n: takesI18n(component) };
}

/** `layers` without each part `parts` does not take. */
export function selectLayers(layers: readonly TemplateLayer[], parts: ComponentParts): TemplateLayer[] {
  return layers.filter((layer) => layer.part === undefined || parts[layer.part]);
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
