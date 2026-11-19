import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n') });
export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }) }, (t) => [index('child_pid_idx').on(t.pid)]);
