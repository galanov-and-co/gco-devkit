/**
 * The few fetch-standard globals `catalogFor` uses, declared for this package's
 * own compile (`lib: es2022`, no DOM or Node types); `init` is for the
 * `./routing` tests, which build requests with headers. Not emitted: the
 * published declarations name the global `Request` and `Response`, which a
 * Worker's types, the DOM library or Node's types supply.
 */
interface Request {}
declare var Request: { prototype: Request; new (input: string, init?: { headers?: Record<string, string> }): Request };
interface Response {
  readonly ok: boolean;
  readonly status: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
interface TextDecoder {
  decode(input: ArrayBuffer): string;
}
declare var TextDecoder: { prototype: TextDecoder; new (): TextDecoder };
