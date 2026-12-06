-- gco:object-post-step v1
CREATE TABLE `kv` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text
) WITHOUT ROWID, STRICT;--> statement-breakpoint
CREATE TABLE `log` (
	`id` integer PRIMARY KEY NOT NULL,
	`msg` text
) STRICT;
