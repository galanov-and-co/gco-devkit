CREATE TABLE `child` (
	`id` integer PRIMARY KEY NOT NULL,
	`pcode` text,
	FOREIGN KEY (`pcode`) REFERENCES `parent`(`code`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`code` text,
	`n` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `parent_code_unique` ON `parent` (`code`);