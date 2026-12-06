-- gco:object-post-step v1
ALTER TABLE `parent` RENAME TO `mother`;--> statement-breakpoint
CREATE TABLE `__new_mother` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_mother`(`id`, `n`) SELECT `id`, `n` FROM `mother`;--> statement-breakpoint
CREATE TABLE `__new_child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	FOREIGN KEY (`pid`) REFERENCES `__new_mother`(`id`) ON UPDATE no action ON DELETE cascade
) STRICT;--> statement-breakpoint
INSERT INTO `__new_child`(`id`, `pid`) SELECT `id`, `pid` FROM `child`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
DROP TABLE `mother`;--> statement-breakpoint
ALTER TABLE `__new_mother` RENAME TO `mother`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;
