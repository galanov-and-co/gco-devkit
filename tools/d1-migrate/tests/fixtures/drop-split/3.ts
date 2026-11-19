import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid') });
