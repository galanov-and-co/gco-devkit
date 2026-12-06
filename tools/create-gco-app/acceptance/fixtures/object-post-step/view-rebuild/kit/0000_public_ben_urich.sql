CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
);
--> statement-breakpoint
CREATE VIEW `parent_named` AS select "id", "n" from "parent";