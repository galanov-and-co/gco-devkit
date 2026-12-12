/**
 * A host's Durable Object class names: what one may be, the class a host is created with, and the module each class
 * lives in.
 */

/** A host's module re-exporting its classes, which its entry re-exports; `add` rewrites it whole. */
export const CLASSES_FILE = 'src/classes.generated.ts';

/** A class name is an identifier wrangler exports and TypeScript declares: PascalCase, ASCII letters and digits. */
export const CLASS_NAME_PATTERN = /^[A-Z][A-Za-z0-9]*$/;

/**
 * Names a class may not take, since its module or its name collides with what every host holds: `Index` would be the
 * entry, `Env` the env module and the type each class imports, `DurableObject` the base class it extends, and
 * `ObjectShell` and `ObjectStub` the shell and stub modules, whose exports are not a class to deploy.
 */
const RESERVED_CLASS_NAMES = ['Index', 'Env', 'DurableObject', 'ObjectShell', 'ObjectStub'];

/** Why `name` cannot be a class, or undefined when it can. */
export function classNameProblem(name: string): string | undefined {
  if (!CLASS_NAME_PATTERN.test(name)) {
    return `"${name}" is not a class name: write it in PascalCase, a capital letter then letters and digits`;
  }
  if (RESERVED_CLASS_NAMES.includes(name)) {
    return `"${name}" is a name every host already uses`;
  }
  return undefined;
}

/** The class a host is created with: its name in PascalCase, `tenant` giving `Tenant`, `chat-room` `ChatRoom`. */
export function hostClassName(hostName: string): string {
  const words = hostName.split(/[^A-Za-z0-9]+/).filter((w) => w.length > 0);
  const pascal = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
  return /^[0-9]/.test(pascal) ? `Do${pascal}` : pascal;
}

/** A class's module in its host, relative to the host's directory: `Room` lives in `src/room.ts`. */
export function classModuleFile(className: string): string {
  return `src/${classModuleStem(className)}.ts`;
}

/** The module's file name without its extension: `ChatRoom` gives `chat-room`. */
export function classModuleStem(className: string): string {
  return className.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2').toLowerCase();
}
