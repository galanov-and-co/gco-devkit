-- gco:object-post-step v1
CREATE TABLE `child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`m` text
) STRICT;--> statement-breakpoint
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
) STRICT;
