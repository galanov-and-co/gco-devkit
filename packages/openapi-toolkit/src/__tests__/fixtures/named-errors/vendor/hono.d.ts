// Minimal hono stub for fixture type-checking
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Context {
  req: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    valid(target: string): any;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json(body: any, status: any): Response;
}

type Handler = (c: Context) => unknown;

export interface Hono<Env = unknown> {
  get(path: string, ...handlers: Handler[]): this;
  post(path: string, ...handlers: Handler[]): this;
  put(path: string, ...handlers: Handler[]): this;
  patch(path: string, ...handlers: Handler[]): this;
  delete(path: string, ...handlers: Handler[]): this;
}
