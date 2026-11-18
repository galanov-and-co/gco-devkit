import { sql } from 'drizzle-orm';
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

export const users = sqliteTable('users', { id: integer('id').primaryKey(), name: text('name') });
export const posts = sqliteTable('posts', { id: integer('id').primaryKey(), uid: integer('uid') }, (t) => [index('posts_uid_idx').on(t.uid)]);
