import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const parent = sqliteTable('mother', { id: integer('id').primaryKey(), n: text('n') });
export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: 'cascade' }) });
export const grandchild = sqliteTable('grandchild', { id: integer('id').primaryKey(), cid: integer('cid').references(() => child.id, { onDelete: 'cascade' }) });
