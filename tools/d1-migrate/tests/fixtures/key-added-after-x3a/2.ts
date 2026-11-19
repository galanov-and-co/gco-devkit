import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const aparent = sqliteTable('aparent', { id: integer('id').primaryKey(), n: text('n').notNull() });
export const zchild = sqliteTable('zchild', { id: integer('id').primaryKey(), pid: integer('pid').references(() => aparent.id, { onDelete: 'cascade' }), m: text('m').notNull() });
