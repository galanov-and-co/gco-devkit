import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const order = sqliteTable('order', { id: integer('id').primaryKey(), group: text('group').notNull(), select: text('select') });
export const spaced = sqliteTable('my table', { id: integer('id').primaryKey(), firstName: text('first name').notNull(), lastName: text('last name') });
export const mixed = sqliteTable('MixedCase', { id: integer('id').primaryKey(), camel: text('CamelCol').notNull(), other: text('OtherCol') });
export const events = sqliteTable('analytics__events', { id: integer('id').primaryKey(), n: text('n').notNull(), x: text('x') });
export const items = sqliteTable('orders__new_items', { id: integer('id').primaryKey(), n: text('n').notNull(), x: text('x') });
export const other = sqliteTable('orders__new_other', { id: integer('id').primaryKey(), n: text('n'), m: text('m') });
export const named = sqliteTable('name', { id: integer('id').primaryKey(), name: text('name').notNull(), named: text('named') });
