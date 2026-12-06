DROP TABLE `mid`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_leaf` (
	`id` integer PRIMARY KEY NOT NULL,
	`mid` integer
);
--> statement-breakpoint
INSERT INTO `__new_leaf`("id", "mid") SELECT "id", "mid" FROM `leaf`;--> statement-breakpoint
DROP TABLE `leaf`;--> statement-breakpoint
ALTER TABLE `__new_leaf` RENAME TO `leaf`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_parent`("id", "n") SELECT "id", "n" FROM `parent`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;