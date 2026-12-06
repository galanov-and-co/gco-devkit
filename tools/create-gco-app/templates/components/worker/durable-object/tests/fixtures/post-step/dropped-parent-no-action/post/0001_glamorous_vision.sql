-- gco:object-post-step v1
CREATE TABLE `__new_child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer
) STRICT;--> statement-breakpoint
INSERT INTO `__new_child`(`id`, `pid`) SELECT `id`, `pid` FROM `child`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;--> statement-breakpoint
DROP TABLE `parent`;
