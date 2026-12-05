/**
 * ESLint rule: keep-objects-asleep
 *
 * A Durable Object bills for every second it is awake. In the files a host's
 * lint config names as object code, this rule flags what keeps one awake:
 *   - a timer: the runtime's `setTimeout`, `setInterval` (bare, through
 *     `globalThis` or `self`, or destructured from them) or `scheduler.wait`,
 *     or a timer imported from node's `timers` or `timers/promises`; the
 *     object's alarm lets it sleep until the time comes. A runtime global is
 *     one no declaration in the file shadows, whether or not the lint config
 *     declares it;
 *   - a standard WebSocket `accept()`: an `.accept()` call with no argument or
 *     one object literal, its options. A server socket from `WebSocketPair`
 *     can use the hibernation API (`ctx.acceptWebSocket()`) instead;
 *   - an outbound WebSocket, which can never hibernate: `new WebSocket(...)`,
 *     or a `fetch` upgrade's socket at its accept: `resp.webSocket.accept()`
 *     with `resp` an awaited fetch (`await fetch(url)`, `await x.fetch(req)`)
 *     or declared from one, or `ws.accept()` where `ws` is declared from such
 *     a `resp.webSocket`. Any other socket keeps the accept message, which
 *     names both remedies: a server socket in `this.webSocket`, or on a session
 *     an awaited helper returns (`await this.getSession(id)`), included.
 *     `this.accept()` is the object's own method and passes.
 *
 * The rule sets a default, not a ban: a line that genuinely needs one carries
 * `// keep-awake: <reason>` on the line directly above it, alone on that line.
 * The comment passes only with a reason, so every exception shows in review
 * and one grep finds them all.
 *
 * Plain AST, no options: which files count as object code is the host's lint
 * config, which names them in `files`.
 */

import type { Rule, Scope } from 'eslint';

const TIMERS = new Set(['setTimeout', 'setInterval']);
/** Names for the global object a timer can be read through. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'self']);
/** Node's timer modules, which `nodejs_compat` provides in a Worker. */
const TIMER_MODULES = new Set(['timers', 'node:timers', 'timers/promises', 'node:timers/promises']);
/** `// keep-awake` with an optional `: <reason>`; the reason is the capture. */
const KEEP_AWAKE = /^\s*keep-awake(?::(.*))?$/;

type EsNode = Rule.Node;
type EsMemberExpression = Extract<Rule.Node, { type: 'MemberExpression' }>;
type EsIdentifier = Extract<Rule.Node, { type: 'Identifier' }>;
/** Just enough of an ESTree node to read a pattern's shape without the `estree` types. */
interface Shape {
  type: string;
  name?: string;
  parent?: Shape;
  key?: Shape;
  id?: Shape;
  init?: Shape | null;
  computed?: boolean;
  expression?: Shape;
  object?: Shape;
  property?: Shape;
  argument?: Shape;
  callee?: Shape;
}

/** Wrappers that leave the value as it is: `x!`, `x as T`, `x satisfies T`, and an optional chain's `a?.b()`. */
const VALUE_WRAPPERS = new Set(['TSNonNullExpression', 'TSAsExpression', 'TSSatisfiesExpression', 'ChainExpression']);

/** `node` with any TypeScript value wrappers taken off. */
function unwrap(node: Shape | null | undefined): Shape | null | undefined {
  let current = node;
  while (current && VALUE_WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

/**
 * Whether `node` is an awaited fetch, a response: `await fetch(url)`, or a
 * `fetch` method's, `await env.FEED.fetch(request)` or `await stub.fetch(request)`.
 * Any other awaited call, a helper that wraps a fetch included, is not traced.
 */
function isAwaitedFetch(node: Shape | null | undefined): boolean {
  const awaited = unwrap(node);
  if (awaited?.type !== 'AwaitExpression') return false;
  const call = unwrap(awaited.argument);
  if (call?.type !== 'CallExpression') return false;
  const callee = unwrap(call.callee);
  if (callee?.type === 'Identifier') return callee.name === 'fetch';
  if (callee?.type !== 'MemberExpression' || callee.property === undefined) return false;
  return propertyName(callee as unknown as EsMemberExpression) === 'fetch';
}

/** The property name a member expression reads when it is written out: `a.b`, `a['b']`. */
function propertyName(node: Pick<EsMemberExpression, 'computed' | 'property'>): string | undefined {
  const { property } = node;
  if (!node.computed && property.type === 'Identifier') return property.name;
  if (node.computed && property.type === 'Literal' && typeof property.value === 'string') {
    return property.value;
  }
  return undefined;
}

/** Whether a reference sits in a type, `typeof setTimeout`, which starts nothing. */
function isTypeQuery(identifier: EsIdentifier): boolean {
  return (identifier.parent as { type: string }).type === 'TSTypeQuery';
}

/** A runtime global: declared by nothing in the file, though the config or a comment may declare it. */
function isRuntimeGlobal(variable: Scope.Variable | null): boolean {
  return variable === null || variable.defs.length === 0;
}

/** The import of node's timers that declares `variable`, if that is how it is declared. */
function timersImport(variable: Scope.Variable | null): Scope.Definition | undefined {
  const def = variable?.defs[0];
  if (def?.type !== 'ImportBinding') return undefined;
  const declaration = def.parent as { source?: { value?: unknown } } | null;
  const source = declaration?.source?.value;
  return typeof source === 'string' && TIMER_MODULES.has(source) ? def : undefined;
}

/** The name an import specifier imports, `setTimeout` in `{ setTimeout as wait }`; none for default or namespace. */
function importedName(def: Scope.Definition): string | undefined {
  const specifier = def.node as { type: string; imported?: { type: string; name?: string; value?: unknown } };
  if (specifier.type !== 'ImportSpecifier' || !specifier.imported) return undefined;
  const name = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
  return typeof name === 'string' ? name : undefined;
}

const rule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Keep Durable Objects asleep: no timer, standard WebSocket accept() or outbound WebSocket without a `// keep-awake: <reason>` line above',
      recommended: false,
    },
    schema: [],
    messages: {
      timer:
        '`{{name}}` keeps the object awake until it fires. Schedule the work with the alarm, or put `// keep-awake: <reason>` directly above this line.',
      accept:
        'A standard WebSocket `accept()` keeps the object awake while the socket is open. Accept a server socket from `WebSocketPair` with `ctx.acceptWebSocket()`, the hibernation API; a client socket can never hibernate and needs `// keep-awake: <reason>` directly above this line.',
      outbound:
        'An outbound WebSocket keeps the object awake while it is open: it can never hibernate. Put `// keep-awake: <reason>` directly above this line if it must stay.',
      missingReason:
        '`// keep-awake` needs a reason: `// keep-awake: <reason>`, so the exception shows in review.',
    },
  },

  create(context: Rule.RuleContext): Rule.RuleListener {
    const { sourceCode } = context;

    /** The `// keep-awake` comment alone on the line directly above `line`, if there is one. */
    function keepAwakeAbove(line: number): { reason: string } | undefined {
      for (const comment of sourceCode.getAllComments()) {
        if (comment.type !== 'Line' || comment.loc?.start.line !== line - 1) continue;
        const before = (sourceCode.lines[line - 2] ?? '').slice(0, comment.loc.start.column);
        if (before.trim() !== '') continue;
        const match = KEEP_AWAKE.exec(comment.value);
        if (match) return { reason: (match[1] ?? '').trim() };
      }
      return undefined;
    }

    function report(node: EsNode, messageId: string, data?: Record<string, string>): void {
      const line = node.loc?.start.line;
      if (line === undefined) return;
      const exception = keepAwakeAbove(line);
      if (exception?.reason) return;
      context.report({ node, messageId: exception ? 'missingReason' : messageId, data });
    }

    /** Report each value read of a timer under `name`. */
    function reportReads(references: Scope.Reference[], name: string): void {
      for (const reference of references) {
        const identifier = reference.identifier as EsIdentifier;
        if (reference.isRead() && !isTypeQuery(identifier)) report(identifier, 'timer', { name });
      }
    }

    /** The variable `identifier`, a reference, resolves to: null for one nothing declares. */
    function resolve(identifier: EsIdentifier): Scope.Variable | null {
      const reference = sourceCode
        .getScope(identifier)
        .references.find((candidate) => candidate.identifier === identifier);
      return reference?.resolved ?? null;
    }

    /** Whether `node` is an identifier naming the runtime's global object. */
    function isGlobalObject(node: Pick<Shape, 'type' | 'name'> | null | undefined): boolean {
      if (node?.type !== 'Identifier' || !GLOBAL_OBJECTS.has(node.name ?? '')) return false;
      return isRuntimeGlobal(resolve(node as EsIdentifier));
    }

    /**
     * The timer a variable holds by its declaration: an import from node's timers
     * (`import { setTimeout as wait } from 'node:timers/promises'`), or a
     * destructuring of the global object (`const { setTimeout } = globalThis`).
     */
    function declaredTimer(variable: Scope.Variable): string | undefined {
      const importDef = timersImport(variable);
      if (importDef) {
        const name = importedName(importDef);
        return name !== undefined && TIMERS.has(name) ? name : undefined;
      }
      const def = variable.defs[0];
      if (def?.type !== 'Variable') return undefined;
      const declarator = def.node as unknown as Shape;
      const property = (def.name as unknown as Shape).parent;
      if (property?.type !== 'Property' || property.computed || property.parent !== declarator.id) return undefined;
      const key = property.key?.name;
      return key !== undefined && TIMERS.has(key) && isGlobalObject(declarator.init) ? key : undefined;
    }

    /** The declarator and binding of the one `const`/`let`/`var` declaration `node`, a name, resolves to. */
    function declarationOf(node: Shape): { declarator: Shape; binding: Shape } | undefined {
      const variable = resolve(node as unknown as EsIdentifier);
      const def = variable?.defs.length === 1 ? variable.defs[0] : undefined;
      if (def?.type !== 'Variable') return undefined;
      return { declarator: def.node as unknown as Shape, binding: def.name as unknown as Shape };
    }

    /** Whether `node` is a fetch response: an awaited fetch, or a name declared from one (`const resp = await fetch(url)`). */
    function isFetchResponse(node: Shape | null | undefined): boolean {
      const target = unwrap(node);
      if (isAwaitedFetch(target)) return true;
      if (target?.type !== 'Identifier') return false;
      const declaration = declarationOf(target);
      return declaration?.declarator.id === declaration?.binding && isAwaitedFetch(declaration?.declarator.init);
    }

    /** Whether `node` reads a fetch response's socket, `resp.webSocket`, written out. */
    function isUpgradeMember(node: Shape | null | undefined): boolean {
      const member = unwrap(node);
      if (member?.type !== 'MemberExpression' || member.property === undefined) return false;
      return (
        propertyName(member as unknown as EsMemberExpression) === 'webSocket' && isFetchResponse(member.object)
      );
    }

    /**
     * Whether `node` is a `fetch` upgrade's client socket: `resp.webSocket` with
     * `resp` a fetch response, or a name declared from it, `const ws =
     * resp.webSocket` or `const { webSocket } = resp`. One step back only, so a
     * server socket kept in a `webSocket` property (`this.webSocket`) is not
     * taken for one; anything not traced keeps the accept message, which names
     * the remedy for each kind.
     */
    function isUpgradeSocket(node: Shape): boolean {
      const target = unwrap(node);
      if (isUpgradeMember(target)) return true;
      if (target?.type !== 'Identifier') return false;
      const declaration = declarationOf(target);
      if (!declaration) return false;
      const { declarator, binding } = declaration;
      if (declarator.id === binding) return isUpgradeMember(declarator.init);
      const property = binding.parent;
      return (
        property?.type === 'Property' &&
        !property.computed &&
        property.parent === declarator.id &&
        property.key?.name === 'webSocket' &&
        isFetchResponse(declarator.init)
      );
    }

    return {
      'Program:exit'(program) {
        const globalScope = sourceCode.getScope(program);
        // Runtime timers: references that resolve to no declaration, or to a global the config declares
        for (const name of TIMERS) {
          const declared = globalScope.set.get(name);
          reportReads(
            [
              ...globalScope.through.filter((reference) => reference.identifier.name === name),
              ...(declared && isRuntimeGlobal(declared) ? declared.references : []),
            ],
            name,
          );
        }
        // Timers held by a declaration: imported from node's timers, or destructured from the global object
        for (const scope of sourceCode.scopeManager.scopes) {
          for (const variable of scope.variables) {
            const name = declaredTimer(variable);
            if (name) reportReads(variable.references, name);
          }
        }
      },

      MemberExpression(node) {
        const name = propertyName(node);
        if (name === undefined || node.object.type !== 'Identifier') return;
        const object = node.object as EsIdentifier;
        // The Workers runtime's own timer
        if (name === 'wait' && object.name === 'scheduler' && isRuntimeGlobal(resolve(object))) {
          report(node, 'timer', { name: 'scheduler.wait' });
          return;
        }
        if (!TIMERS.has(name)) return;
        if (isGlobalObject(object)) {
          report(node, 'timer', { name });
          return;
        }
        // `timers.setTimeout` through a default or namespace import, or node's `promises` export
        const def = timersImport(resolve(object));
        if (def && (def.node.type !== 'ImportSpecifier' || importedName(def) === 'promises')) {
          report(node, 'timer', { name });
        }
      },

      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || propertyName(callee) !== 'accept') return;
        // An object is never itself a WebSocket: `this.accept()` is its own method
        if (callee.object.type === 'ThisExpression') return;
        const [options, ...rest] = node.arguments;
        if (rest.length > 0 || (options !== undefined && options.type !== 'ObjectExpression')) return;
        // A `fetch` upgrade's socket, `res.webSocket`, is a client: it can never hibernate
        report(node, isUpgradeSocket(callee.object as unknown as Shape) ? 'outbound' : 'accept');
      },

      NewExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression'
              ? propertyName(callee)
              : undefined;
        if (name === 'WebSocket') report(node, 'outbound');
      },
    };
  },
};

export default rule;
