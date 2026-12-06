CREATE TABLE `example__item` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `example__item_name_idx` ON `example__item` (`name`);--> statement-breakpoint
CREATE TABLE `example__tag` (
	`id` integer PRIMARY KEY NOT NULL,
	`label` text NOT NULL
);
