-- gco:object-post-step v1
CREATE TABLE `child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `parent`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
CREATE TABLE `grand` (
	`id` integer PRIMARY KEY NOT NULL,
	`cid` integer,
	FOREIGN KEY (`cid`) REFERENCES `child`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text
) STRICT;
