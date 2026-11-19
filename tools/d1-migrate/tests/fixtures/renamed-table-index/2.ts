import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n') }, (t) => [index('mother_n_idx').on(t.n), check('mother_id_positive', sql`${t.id} > 0`)]);
