PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL,
	`up` text GENERATED ALWAYS AS (upper(n)) VIRTUAL
);
--> statement-breakpoint
INSERT INTO `__new_parent`("id", "n", "up") SELECT "id", "n", "up" FROM `parent`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;--> statement-breakpoint
PRAGMA foreign_keys=ON;