-- gco:object-post-step v1
CREATE TABLE `node` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`n` text,
	FOREIGN KEY (`pid`) REFERENCES `node`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;
