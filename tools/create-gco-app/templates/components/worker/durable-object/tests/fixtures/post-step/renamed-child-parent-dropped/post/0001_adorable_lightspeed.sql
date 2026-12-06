-- gco:object-post-step v1
ALTER TABLE `child` RENAME TO `kid`;--> statement-breakpoint
CREATE TABLE `__new_kid` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer
) STRICT;--> statement-breakpoint
INSERT INTO `__new_kid`(`id`, `pid`) SELECT `id`, `pid` FROM `kid`;--> statement-breakpoint
DROP TABLE `kid`;--> statement-breakpoint
ALTER TABLE `__new_kid` RENAME TO `kid`;--> statement-breakpoint
DROP TABLE `parent`;
