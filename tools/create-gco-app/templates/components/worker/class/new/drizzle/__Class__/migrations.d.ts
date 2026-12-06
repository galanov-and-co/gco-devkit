// drizzle-kit's `migrations.js` beside this file, typed from the migrator's `config` parameter, so the class imports
// it with no `allowJs`. drizzle-kit leaves this file in place.
import type { migrate } from 'drizzle-orm/durable-sqlite/migrator';

declare const migrations: Parameters<typeof migrate>[1];
export default migrations;
