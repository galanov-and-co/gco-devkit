-- gco:object-post-step v1
ALTER TABLE `parent` RENAME TO `mother`;--> statement-breakpoint
ALTER TABLE `mother` RENAME COLUMN "y" TO "z";--> statement-breakpoint
CREATE TABLE `__new_mother` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL,
	`z` text
) STRICT;--> statement-breakpoint
INSERT INTO `__new_mother`(`id`, `n`, `z`) SELECT `id`, `n`, `z` FROM `mother`;--> statement-breakpoint
DROP TABLE `mother`;--> statement-breakpoint
ALTER TABLE `__new_mother` RENAME TO `mother`;
