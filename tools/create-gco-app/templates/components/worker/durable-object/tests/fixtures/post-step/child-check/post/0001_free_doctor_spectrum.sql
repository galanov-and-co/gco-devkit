-- gco:object-post-step v1
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_parent`(`id`, `n`) SELECT `id`, `n` FROM `parent`;--> statement-breakpoint
CREATE TABLE `__new_child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`v` integer,
	FOREIGN KEY (`pid`) REFERENCES `__new_parent`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "child_v_positive" CHECK("__new_child"."v" > 0)
) STRICT;--> statement-breakpoint
INSERT INTO `__new_child`(`id`, `pid`, `v`) SELECT `id`, `pid`, `v` FROM `child`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;--> statement-breakpoint
CREATE UNIQUE INDEX `child_v_unique` ON `child` (`v`);
