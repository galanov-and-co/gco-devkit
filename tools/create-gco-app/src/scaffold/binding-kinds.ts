import path from 'node:path';
import type { Binding } from '../manifest/bindings.js';
import { TEMPLATES_DIR } from './templates-dir.js';

/**
 * One binding kind's part of a worker: the directory under `templates/bindings/` holding its fragments, and the
 * fragment each slot renders. A worker template calls `it.slot('<slot>')` where the part goes; the slot renders the
 * fragment once per binding, in `.gco.spec.json` order, with the bound database as `it.binding`.
 */
export interface BindingKindEntry {
  dir: string;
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
    fragments: {
      'app-variable': 'app-variable.ts.eta',
      'env-binding-name': 'env-binding-name.ts.eta',
      'env-schema-field': 'env-schema-field.ts.eta',
      'eslint-schema-ownership': 'eslint-schema-ownership.js.eta',
      'package-dev-dependency': 'package-dev-dependency.json.eta',
      'schema-import-pattern': 'schema-import-pattern.ts.eta',
      'schema-package': 'schema-package.ts.eta',
      'test-binding-defined': 'test-binding-defined.ts.eta',
      'test-empty-binding': 'test-empty-binding.ts.eta',
      'test-env-field': 'test-env-field.d.ts.eta',
      'test-env-param': 'test-env-param.ts.eta',
      'test-migrations': 'test-migrations.ts.eta',
      'test-mock-binding': 'test-mock-binding.ts.eta',
      'test-session-binding': 'test-session-binding.ts.eta',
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
