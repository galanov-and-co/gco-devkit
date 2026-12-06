-- gco:object-post-step v1
CREATE TABLE `child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `parent`(`id`) ON UPDATE no action ON DELETE cascade
) STRICT;--> statement-breakpoint
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
) STRICT;--> statement-breakpoint
CREATE INDEX `parent_n_idx` ON `parent` (`n`);
