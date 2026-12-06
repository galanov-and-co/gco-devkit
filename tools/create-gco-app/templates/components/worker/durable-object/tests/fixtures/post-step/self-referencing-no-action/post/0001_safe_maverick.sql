-- gco:object-post-step v1
CREATE TABLE `__new_node` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`n` text NOT NULL,
	FOREIGN KEY (`pid`) REFERENCES `__new_node`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
INSERT INTO `__new_node`(`id`, `pid`, `n`) SELECT `id`, `pid`, `n` FROM `node`;--> statement-breakpoint
DROP TABLE `node`;--> statement-breakpoint
ALTER TABLE `__new_node` RENAME TO `node`;
