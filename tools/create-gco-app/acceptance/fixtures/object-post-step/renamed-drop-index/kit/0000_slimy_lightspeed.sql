CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
);
--> statement-breakpoint
CREATE INDEX `parent_n_idx` ON `parent` (`n`);