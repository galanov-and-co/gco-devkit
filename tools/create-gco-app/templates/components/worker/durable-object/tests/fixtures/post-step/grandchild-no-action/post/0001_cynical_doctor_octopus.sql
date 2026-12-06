-- gco:object-post-step v1
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_parent`(`id`, `n`) SELECT `id`, `n` FROM `parent`;--> statement-breakpoint
CREATE TABLE `__new_child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `__new_parent`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
INSERT INTO `__new_child`(`id`, `pid`) SELECT `id`, `pid` FROM `child`;--> statement-breakpoint
CREATE TABLE `__new_grand` (
	`id` integer PRIMARY KEY NOT NULL,
	`cid` integer,
	FOREIGN KEY (`cid`) REFERENCES `__new_child`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
INSERT INTO `__new_grand`(`id`, `cid`) SELECT `id`, `cid` FROM `grand`;--> statement-breakpoint
DROP TABLE `grand`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;--> statement-breakpoint
ALTER TABLE `__new_grand` RENAME TO `grand`;
