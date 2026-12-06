import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// The example module's tables, each named `example__<entity>`. drizzle-kit reads this file through the class's
// config (`drizzle/<Class>.config.ts`), so it imports relatively and nothing else.
export const item = sqliteTable('example__item', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  name: text('name').notNull(),
  createdAt: integer('created_at').notNull(),
});
