PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_example__item` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_example__item`("id", "name", "created_at") SELECT "id", "name", "created_at" FROM `example__item`;--> statement-breakpoint
DROP TABLE `example__item`;--> statement-breakpoint
ALTER TABLE `__new_example__item` RENAME TO `example__item`;--> statement-breakpoint
PRAGMA foreign_keys=ON;