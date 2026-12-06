CREATE TABLE `a` (
	`id` integer PRIMARY KEY NOT NULL,
	`bid` integer,
	`n` text,
	FOREIGN KEY (`bid`) REFERENCES `b`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `b` (
	`id` integer PRIMARY KEY NOT NULL,
	`aid` integer,
	FOREIGN KEY (`aid`) REFERENCES `a`(`id`) ON UPDATE no action ON DELETE no action
);
