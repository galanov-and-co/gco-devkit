import path from 'node:path';
import type { Binding } from '../manifest/bindings.js';
import type { DatabaseResource } from '../manifest/read.js';
import type { WorkerRole } from '../engine/template.js';
import { TEMPLATES_DIR } from './templates-dir.js';

/**
 * One binding kind's part of a worker: the directory under `templates/bindings/` holding its fragments, and the
 * fragment each slot renders. A worker template calls `it.slot('<slot>')` where the part goes; the slot renders the
 * fragment once per binding, in `.gco.spec.json` order, with the bound database as `it.binding`.
 */
export interface BindingKindEntry {
  dir: string;
  /** The worker roles that may hold a binding of this kind: `add binding` refuses it on any other. */
  roles: readonly WorkerRole[];
  /** The resource a binding of this kind names by its `to`, among the project's databases; `undefined` when none. */
  target: (databases: readonly DatabaseResource[], to: string) => DatabaseResource | undefined;
  /** How a message names the resource this kind binds. */
  targetNoun: string;
  /** Slot name to fragment file, relative to `dir`. */
  fragments: Readonly<Record<string, string>>;
}

/**
 * The binding-kind table: one entry per kind `.gco.spec.json` accepts (`BINDING_KIND_NAMES`);
 * `binding-kinds.test.ts` fails until the table, the directory and the slot calls agree.
 */
export const BINDING_KINDS: Readonly<Record<Binding['kind'], BindingKindEntry>> = {
  d1: {
    dir: 'd1',
    roles: ['http', 'durable-object'],
    target: (databases, to) => databases.find((d) => d.type === 'd1' && d.name === to),
    targetNoun: 'D1 database',
    fragments: {
      'generated-binding': 'generated-binding.ts.eta',
      'package-dev-dependency': 'package-dev-dependency.json.eta',
      'wrangler-bindings': 'wrangler-bindings.toml.eta',
      'wrangler-production': 'wrangler-production.toml.eta',
      'wrangler-staging': 'wrangler-staging.toml.eta',
    },
  },
};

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
export function bindingTarget(binding: Binding, databases: readonly DatabaseResource[]): DatabaseResource {
  const entry = BINDING_KINDS[binding.kind];
  const target = entry.target(databases, binding.to);
  if (target !== undefined) return target;
  throw new Error(
    `A worker binds ${binding.kind} "${binding.to}", which names no ${entry.targetNoun} in .gco.spec.json. ` +
      'readManifest and add refuse such a binding before this point: this is a create-gco-app bug.',
  );
}
