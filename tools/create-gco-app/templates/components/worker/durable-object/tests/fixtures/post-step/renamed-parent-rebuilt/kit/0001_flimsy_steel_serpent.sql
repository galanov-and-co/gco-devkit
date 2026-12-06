ALTER TABLE `parent` RENAME TO `mother`;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_mother` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_mother`("id", "n") SELECT "id", "n" FROM `mother`;--> statement-breakpoint
DROP TABLE `mother`;--> statement-breakpoint
ALTER TABLE `__new_mother` RENAME TO `mother`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `mother`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_child`("id", "pid") SELECT "id", "pid" FROM `child`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;