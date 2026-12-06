-- gco:object-post-step v1
CREATE TABLE `__new_kv` (
	`k` text PRIMARY KEY NOT NULL,
	`v` text NOT NULL
) WITHOUT ROWID, STRICT;--> statement-breakpoint
INSERT INTO `__new_kv`(`k`, `v`) SELECT `k`, `v` FROM `kv`;--> statement-breakpoint
DROP TABLE `kv`;--> statement-breakpoint
ALTER TABLE `__new_kv` RENAME TO `kv`;
