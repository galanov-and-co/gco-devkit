-- gco:object-post-step v1
ALTER TABLE `child` RENAME TO `kid`;--> statement-breakpoint
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_parent`(`id`, `n`) SELECT `id`, `n` FROM `parent`;--> statement-breakpoint
CREATE TABLE `__new_kid` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `__new_parent`(`id`) ON UPDATE no action ON DELETE cascade
) STRICT;--> statement-breakpoint
INSERT INTO `__new_kid`(`id`, `pid`) SELECT `id`, `pid` FROM `kid`;--> statement-breakpoint
DROP TABLE `kid`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;--> statement-breakpoint
ALTER TABLE `__new_kid` RENAME TO `kid`;
