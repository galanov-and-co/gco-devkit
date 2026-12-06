/**
 * A fake Durable Object namespace for a caller's unit tests: no runtime, no host. Each stub answers with the
 * methods a test gives it, typed by the host's class, so a test that calls a method the class lacks, or passes it
 * the wrong arguments, fails to type-check. The namespace records every `get` and `getByName`, with its options,
 * so a test can read where a call placed its object.
 */

/** A class's callable methods, each answering with what the real method resolves to, or a promise of it. */
export type FakeMethods<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]?: T[K] extends (
    ...args: infer Args
  ) => infer Result
    ? (...args: Args) => Awaited<Result> | Promise<Awaited<Result>>
    : never;
};

/** One `get` or `getByName` call the fake namespace took. */
export interface FakeObjectCall {
  readonly method: 'get' | 'getByName';
  readonly name: string;
  readonly options: DurableObjectNamespaceGetDurableObjectOptions | undefined;
}

export interface FakeObjectNamespace<T extends Rpc.DurableObjectBranded | undefined> {
  /** The namespace to put in the env a test passes to the code under test. */
  readonly namespace: DurableObjectNamespace<T>;
  /** Every `get` and `getByName` call, in order. */
  readonly calls: readonly FakeObjectCall[];
}

/** A fake id: the name it came from, as `idFromName` gives it. */
function fakeId(name: string): DurableObjectId {
  return {
    name,
    toString: () => name,
    equals: (other: DurableObjectId) => other.toString() === name,
  };
}

/**
 * A fake namespace of the class `T`, answering each method in `methods`. A method a test did not give rejects,
 * naming it, so a call the test did not expect never passes silently.
 */
export function fakeObjectNamespace<T extends Rpc.DurableObjectBranded | undefined>(
  methods: FakeMethods<T>,
): FakeObjectNamespace<T> {
  const calls: FakeObjectCall[] = [];
  const answers = methods as Record<string, (...args: unknown[]) => unknown>;
  const stub = (id: DurableObjectId): DurableObjectStub<T> =>
    new Proxy(
      { id, name: id.name },
      {
        get(target, key) {
          if (key === 'id' || key === 'name') return target[key];
          if (typeof key !== 'string' || key === 'then') return undefined;
          return (...args: unknown[]) =>
            Promise.resolve().then(() => {
              const answer = answers[key];
              if (answer === undefined) throw new Error(`the fake object was given no "${key}"`);
              return answer(...args);
            });
        },
      },
    ) as unknown as DurableObjectStub<T>;
  const namespace = {
    idFromName: fakeId,
    get(id: DurableObjectId, options?: DurableObjectNamespaceGetDurableObjectOptions) {
      calls.push({ method: 'get', name: id.toString(), options });
      return stub(id);
    },
    getByName(name: string, options?: DurableObjectNamespaceGetDurableObjectOptions) {
      calls.push({ method: 'getByName', name, options });
      return stub(fakeId(name));
    },
  } as unknown as DurableObjectNamespace<T>;
  return { namespace, calls };
}
