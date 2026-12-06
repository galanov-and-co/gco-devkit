ALTER TABLE `parent` RENAME TO `mother`;--> statement-breakpoint
ALTER TABLE `mother` ADD `x` text;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mother` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text,
	`x` text,
	CONSTRAINT "mother_id_positive" CHECK("__new_mother"."id" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_mother`("id", "n", "x") SELECT "id", "n", "x" FROM `mother`;--> statement-breakpoint
DROP TABLE `mother`;--> statement-breakpoint
ALTER TABLE `__new_mother` RENAME TO `mother`;--> statement-breakpoint
PRAGMA foreign_keys=ON;