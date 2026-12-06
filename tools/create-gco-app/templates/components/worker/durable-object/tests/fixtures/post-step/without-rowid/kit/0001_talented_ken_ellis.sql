PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_kv` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_kv`("k", "v") SELECT "k", "v" FROM `kv`;--> statement-breakpoint
DROP TABLE `kv`;--> statement-breakpoint
ALTER TABLE `__new_kv` RENAME TO `kv`;--> statement-breakpoint
PRAGMA foreign_keys=ON;