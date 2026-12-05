/**
 * ESLint rule: keep-objects-asleep
 *
 * A Durable Object bills for every second it is awake. In the files a host's
 * lint config names as object code, this rule flags what keeps one awake:
 *   - a timer: `setTimeout` or `setInterval`, global (`globalThis.`/`self.`
 *     included) or imported from node's `timers` or `timers/promises`; the
 *     object's alarm lets it sleep until the time comes;
 *   - a standard WebSocket `accept()`, a no-argument `.accept()` call; the
 *     hibernation API (`ctx.acceptWebSocket()`) lets it sleep between messages.
 *     An outbound socket opened by a `fetch` upgrade is caught here, at its
 *     `accept()`;
 *   - an outbound WebSocket, `new WebSocket(...)`, which can never hibernate.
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

/** The import of node's timers that declares `variable`, if that is how it is declared. */
function timersImport(variable: Scope.Variable): Scope.Definition | undefined {
  const def = variable.defs[0];
  if (def?.type !== 'ImportBinding') return undefined;
  const declaration = def.parent as { source?: { value?: unknown } } | null;
  const source = declaration?.source?.value;
  return typeof source === 'string' && TIMER_MODULES.has(source) ? def : undefined;
}

/** The timer name an import specifier brings in under its local name, if it imports one. */
function importedTimerName(def: Scope.Definition): string | undefined {
  const specifier = def.node as { type: string; imported?: { type: string; name?: string; value?: unknown } };
  if (specifier.type !== 'ImportSpecifier' || !specifier.imported) return undefined;
  const name = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value;
  return typeof name === 'string' && TIMERS.has(name) ? name : undefined;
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
        'A standard WebSocket `accept()` keeps the object awake while the socket is open. Accept it with `ctx.acceptWebSocket()`, the hibernation API, or put `// keep-awake: <reason>` directly above this line.',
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

    /** Report each value reference to a timer under `name`. */
    function reportReferences(references: Scope.Reference[], name: string): void {
      for (const reference of references) {
        const identifier = reference.identifier as EsIdentifier;
        if (!isTypeQuery(identifier)) report(identifier, 'timer', { name });
      }
    }

    return {
      'Program:exit'(program) {
        const globalScope = sourceCode.getScope(program);
        // Global timers: references that resolve to no declaration in the file
        for (const name of TIMERS) {
          reportReferences(
            globalScope.through.filter((reference) => reference.identifier.name === name),
            name,
          );
        }
        // Imported timers: `import { setTimeout as wait } from 'node:timers/promises'`
        for (const scope of globalScope.childScopes) {
          for (const variable of scope.variables) {
            const def = timersImport(variable);
            const name = def && importedTimerName(def);
            if (name) reportReferences(variable.references, name);
          }
        }
      },

      MemberExpression(node) {
        const name = propertyName(node);
        if (name === undefined || !TIMERS.has(name) || node.object.type !== 'Identifier') return;
        const objectName = node.object.name;
        if (GLOBAL_OBJECTS.has(objectName)) {
          report(node, 'timer', { name });
          return;
        }
        // `timers.setTimeout` through a default or namespace import of node's timers
        const variable = sourceCode
          .getScope(node)
          .references.find((reference) => reference.identifier === node.object)?.resolved;
        const def = variable && timersImport(variable);
        if (def && def.node.type !== 'ImportSpecifier') {
          report(node, 'timer', { name });
        }
      },

      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || node.arguments.length > 0) return;
        if (propertyName(callee) === 'accept') report(node, 'accept');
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
