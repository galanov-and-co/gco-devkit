import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const node = sqliteTable('node', { id: integer('id').primaryKey(), pid: integer('pid').references((): AnySQLiteColumn => node.id, { onDelete: '__A__' }), n: text('n').notNull() });
