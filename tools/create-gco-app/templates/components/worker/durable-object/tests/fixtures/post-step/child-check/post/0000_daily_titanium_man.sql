-- gco:object-post-step v1
CREATE TABLE `child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`v` integer,
	FOREIGN KEY (`pid`) REFERENCES `parent`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "child_v_positive" CHECK("child"."v" > 0)
) STRICT;--> statement-breakpoint
CREATE UNIQUE INDEX `child_v_unique` ON `child` (`v`);--> statement-breakpoint
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
) STRICT;
