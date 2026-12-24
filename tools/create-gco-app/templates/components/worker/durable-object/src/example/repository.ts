import { asc, count } from 'drizzle-orm';
import type { DrizzleSqliteDODatabase } from 'drizzle-orm/durable-sqlite';

import { item } from '#schema/example';

import type { Item } from './types.js';

/** Adds an item named `name`, created now: by itself with the object's `db`, or as part of an `atomically()` block. */
export async function addItem(db: DrizzleSqliteDODatabase, name: string): Promise<Item> {
  const [row] = await db.insert(item).values({ name, createdAt: Date.now() }).returning();
  return row!;
}

/** Every item, oldest first. */
export async function listItems(db: DrizzleSqliteDODatabase): Promise<Item[]> {
  return db.select().from(item).orderBy(asc(item.createdAt), asc(item.id));
}

/** How many items there are, read synchronously. */
export function countItems(db: DrizzleSqliteDODatabase): number {
  return db.select({ n: count() }).from(item).get()!.n;
}
