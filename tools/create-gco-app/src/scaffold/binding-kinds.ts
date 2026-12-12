import path from 'node:path';
import { bindingEnvName, type Binding } from '../manifest/bindings.js';
import type { DatabaseResource } from '../manifest/read.js';
import type { Component, WorkerRole } from '../engine/template.js';
import { TEMPLATES_DIR } from './templates-dir.js';

/** What a binding's target is resolved among: the project's databases and components. */
export interface BindingResources {
  databases: readonly DatabaseResource[];
  components: readonly Component[];
}

/**
 * Another worker a binding names, as its fragments read it: the binding itself, its env name and, for a Durable
 * Object, the host's package the caller reads the class's type from.
 */
export interface BoundWorker extends Binding {
  envName: string;
  package: string;
}

/** What a fragment reads as `it.binding`: a D1 database, or the worker a cross-script binding names. */
export type BindingTargetValue = DatabaseResource | BoundWorker;

/**
 * One binding kind's part of a worker: the directory under `templates/bindings/` holding its fragments, and the
 * fragment each slot renders. A worker template calls `it.slot('<slot>')` where the part goes; the slot renders the
 * fragment once per binding of a kind that fills it, in `.gco.spec.json` order, with the binding's target as
 * `it.binding`. A kind fills only the slots its part has: a slot renders nothing for a binding of any other kind.
 */
export interface BindingKindEntry {
  dir: string;
  /**
   * The worker roles `add binding` lets reach the kind's own checks: it refuses the kind on any other. Passing here
   * does not admit a binding: `crossScriptProblem` may still refuse it.
   */
  roles: readonly WorkerRole[];
  /** The resource a binding of this kind names, among the project's databases and components; `undefined` when none. */
  target: (resources: BindingResources, binding: Binding) => BindingTargetValue | undefined;
  /** How a message names the resource this kind binds. */
  targetNoun: string;
  /** Slot name to fragment file, relative to `dir`. */
  fragments: Readonly<Record<string, string>>;
}

/** A worker's role, read here rather than through `engine/template.ts`, which imports this table. */
const roleOf = (component: Component): WorkerRole => component.role ?? 'http';

/** The worker named `to` that `accepts`, read as a cross-script binding's target. */
function boundWorker(
  components: readonly Component[],
  binding: Binding,
  accepts: (component: Component) => boolean,
): BoundWorker | undefined {
  const component = components.find((c) => c.type === 'worker' && c.name === binding.to);
  if (component === undefined || !accepts(component)) return undefined;
  return { ...binding, envName: bindingEnvName(binding), package: `@worker/${binding.to}` };
}

/**
 * The binding-kind table: one entry per kind `.gco.spec.json` accepts (`BINDING_KIND_NAMES`);
 * `binding-kinds.test.ts` fails until the table, the directory and the slot calls agree.
 */
export const BINDING_KINDS: Readonly<Record<Binding['kind'], BindingKindEntry>> = {
  d1: {
    dir: 'd1',
    roles: ['http', 'durable-object'],
    target: ({ databases }, { to }) => databases.find((d) => d.type === 'd1' && d.name === to),
    targetNoun: 'D1 database',
    fragments: {
      'generated-binding': 'generated-binding.ts.eta',
      'package-dev-dependency': 'package-dev-dependency.json.eta',
      'wrangler-bindings': 'wrangler-bindings.toml.eta',
      'wrangler-production': 'wrangler-production.toml.eta',
      'wrangler-staging': 'wrangler-staging.toml.eta',
    },
  },
  'durable-object': {
    dir: 'durable-object',
    // A host passes this role check so that `crossScriptProblem` (manifest/check.ts) refuses it with the reason: hosts
    // deploy side by side, so a host could go out before the class it binds. It refuses `add binding` and the manifest
    // alike.
    roles: ['http', 'durable-object'],
    target: ({ components }, binding) =>
      boundWorker(components, binding, (c) => roleOf(c) === 'durable-object' && (c.classes ?? []).includes(binding.class ?? '')),
    targetNoun: 'host holding that class',
    fragments: {
      'generated-binding': 'generated-binding.ts.eta',
      'generated-bound-class': 'generated-bound-class.ts.eta',
      'package-dev-dependency': 'package-dev-dependency.json.eta',
      'wrangler-bindings': 'wrangler-bindings.toml.eta',
      'wrangler-production': 'wrangler-production.toml.eta',
      'wrangler-staging': 'wrangler-staging.toml.eta',
    },
  },
  worker: {
    dir: 'worker',
    roles: ['http', 'durable-object'],
    target: ({ components }, binding) => boundWorker(components, binding, (c) => roleOf(c) === 'http'),
    targetNoun: 'HTTP worker',
    fragments: {
      'generated-binding': 'generated-binding.ts.eta',
      'wrangler-bindings': 'wrangler-bindings.toml.eta',
      'wrangler-production': 'wrangler-production.toml.eta',
      'wrangler-staging': 'wrangler-staging.toml.eta',
    },
  },
};

/** Whether binding kind `kind` fills `slot`. */
export function kindFillsSlot(kind: Binding['kind'], slot: string): boolean {
  return Object.hasOwn(BINDING_KINDS[kind].fragments, slot);
}

/** Whether any binding kind fills `slot`. */
export function isKnownSlot(slot: string): boolean {
  return Object.values(BINDING_KINDS).some((entry) => Object.hasOwn(entry.fragments, slot));
}

/** The fragment file binding kind `kind` renders into `slot`. Throws on a slot the kind does not fill. */
export function bindingFragmentPath(kind: Binding['kind'], slot: string): string {
  const entry = BINDING_KINDS[kind];
  const file = Object.hasOwn(entry.fragments, slot) ? entry.fragments[slot] : undefined;
  if (file === undefined) throw new Error(`binding kind "${kind}" fills no slot "${slot}".`);
  return path.join(TEMPLATES_DIR, 'bindings', entry.dir, file);
}

/**
 * The resource `binding` names, resolved by its kind. Throws on a binding that resolves to none: `readManifest` and
 * `add` refuse such a binding first, so reaching it is a create-gco-app bug, never a silently unbound part.
 */
export function bindingTarget(binding: Binding, resources: BindingResources): BindingTargetValue {
  const entry = BINDING_KINDS[binding.kind];
  const target = entry.target(resources, binding);
  if (target !== undefined) return target;
  throw new Error(
    `A worker binds ${binding.kind} "${binding.to}"${binding.class === undefined ? '' : ` ${binding.class}`}, which names no ${entry.targetNoun} in .gco.spec.json. ` +
      'readManifest and add refuse such a binding before this point: this is a create-gco-app bug.',
  );
}
