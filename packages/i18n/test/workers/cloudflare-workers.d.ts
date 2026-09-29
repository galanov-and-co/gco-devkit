/** The part of workerd's `cloudflare:workers` module these tests read: the Worker's bindings. */
declare module 'cloudflare:workers' {
  export const env: { ASSETS: { fetch(request: Request): Promise<Response> } };
}
