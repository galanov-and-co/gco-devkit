/** The fixture worker's bindings (test/fixture/wrangler.toml). */
import type { LoopMessage, ScheduledObject } from './fixture/worker.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      SCHEDULED: DurableObjectNamespace<ScheduledObject>;
      CF_VERSION_METADATA?: WorkerVersionMetadata;
      SCHEDULER_PAUSED?: string | number;
      SCHEDULER_MAX_WAKES?: string;
      LOOP_QUEUE: Queue<LoopMessage>;
      LOOP_SERVICE: Fetcher;
    }
  }
}
