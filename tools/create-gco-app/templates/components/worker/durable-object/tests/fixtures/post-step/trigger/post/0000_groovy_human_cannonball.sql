-- gco:object-post-step v1
CREATE TABLE `parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text,
	`members` integer NOT NULL
) STRICT;
