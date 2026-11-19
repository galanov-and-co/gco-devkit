import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const order = sqliteTable('order', { id: integer('id').primaryKey(), group: text('group') });
export const spaced = sqliteTable('my table', { id: integer('id').primaryKey(), firstName: text('first name') });
export const mixed = sqliteTable('MixedCase', { id: integer('id').primaryKey(), camel: text('CamelCol') });
export const events = sqliteTable('analytics__events', { id: integer('id').primaryKey(), n: text('n') });
export const items = sqliteTable('orders__new_items', { id: integer('id').primaryKey(), n: text('n') });
export const other = sqliteTable('orders__new_other', { id: integer('id').primaryKey(), n: text('n'), m: text('m') });
export const named = sqliteTable('name', { id: integer('id').primaryKey(), name: text('name') });
