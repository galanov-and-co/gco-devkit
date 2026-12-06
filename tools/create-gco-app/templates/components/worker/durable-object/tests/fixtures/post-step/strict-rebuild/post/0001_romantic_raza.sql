-- gco:object-post-step v1
CREATE TABLE `__new_example__item` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`created_at` integer NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_example__item`(`id`, `name`, `created_at`) SELECT `id`, `name`, `created_at` FROM `example__item`;--> statement-breakpoint
DROP TABLE `example__item`;--> statement-breakpoint
ALTER TABLE `__new_example__item` RENAME TO `example__item`;
