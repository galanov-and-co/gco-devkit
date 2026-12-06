// The host's entry: it exports each Durable Object class through `#/classes.generated.js`, which
// `create-gco-app add durable-object` rewrites from the host's "classes". This file is yours from
// here: `add` never writes it again. Add a `scheduled` handler to the default export for a cron.
// The empty default export keeps the script a module worker, which a Durable Object class needs.
import type { Env } from '#/env.js';

export * from '#/classes.generated.js';

export default {} satisfies ExportedHandler<Env>;
