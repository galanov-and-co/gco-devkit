import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const parent = sqliteTable('parent', { id: integer('id').primaryKey(), n: text('n') });
export const child = sqliteTable('child', { id: integer('id').primaryKey(), pid: integer('pid').references(() => parent.id, { onDelete: '__A__' }) });
export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name') });
