/** The fixture worker's bindings (test/fixture/wrangler.toml). */
import type { ScheduledObject } from './fixture/worker.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      SCHEDULED: DurableObjectNamespace<ScheduledObject>;
    }
  }
}
