// Allowed in a core file: typebox, a node: built-in, a sibling module, and Claude or Codex named in a comment.
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { readFile } from 'node:fs/promises';
import { other } from './other.js';

/* A block comment naming pi and fal. */
export const api = 'the capital of a falsy value, an api, a pipe';
export const schema = Type.Object({ name: Type.String() });
export const check = (value: unknown): boolean => Value.Check(schema, value);
export const read = (path: string): Promise<string> => readFile(path, 'utf8');
export { other };
