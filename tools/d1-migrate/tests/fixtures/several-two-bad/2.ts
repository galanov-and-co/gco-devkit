import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const a = sqliteTable('a', { id: integer('id').primaryKey(), n: text('n'), x: text('x') });
export const b = sqliteTable('b', { id: integer('id').primaryKey(), n: text('n'), x: text('x') });
