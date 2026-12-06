ALTER TABLE `parent` RENAME TO `mother`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mother` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text,
	`x` text
);
--> statement-breakpoint
INSERT INTO `__new_mother`("id", "n", "x") SELECT "id", "n", "x" FROM `mother`;--> statement-breakpoint
DROP TABLE `mother`;--> statement-breakpoint
ALTER TABLE `__new_mother` RENAME TO `mother`;--> statement-breakpoint
PRAGMA foreign_keys=ON;