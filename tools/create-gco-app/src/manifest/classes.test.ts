import { describe, expect, it } from 'vitest';
import { classModuleFile, classNameProblem, hostClassName } from './classes.js';

describe('a host\'s class names', () => {
  it.each([
    ['tenant', 'Tenant'],
    ['chat-room', 'ChatRoom'],
    ['ledger2', 'Ledger2'],
  ])('creates host %s with class %s', (host, cls) => {
    expect(hostClassName(host)).toBe(cls);
    expect(classNameProblem(cls)).toBeUndefined();
  });

  it.each([
    ['Room', 'src/room.ts'],
    ['ChatRoom', 'src/chat-room.ts'],
    ['HTTPCache', 'src/http-cache.ts'],
    ['Room2', 'src/room2.ts'],
  ])('puts class %s in %s', (cls, file) => {
    expect(classModuleFile(cls)).toBe(file);
  });

  it('refuses a name that is not PascalCase, or one every host already uses', () => {
    for (const name of ['room', 'Chat-Room', '2Room', '', 'Room_1']) expect(classNameProblem(name)).toMatch(/not a class name/);
    for (const name of ['Index', 'Env', 'DurableObject']) expect(classNameProblem(name)).toMatch(/already uses/);
  });
});
