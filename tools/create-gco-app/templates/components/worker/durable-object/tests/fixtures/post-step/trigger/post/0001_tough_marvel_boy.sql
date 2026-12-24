-- gco:object-post-step v1
CREATE TABLE `log` (
	`id` integer PRIMARY KEY NOT NULL,
	`line` text
) STRICT;--> statement-breakpoint
CREATE TABLE `member` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`role` text,
	FOREIGN KEY (`pid`) REFERENCES `parent`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
CREATE INDEX `member_pid_idx` ON `member` (`pid`);--> statement-breakpoint
CREATE TABLE `__new_parent` (
	`id` integer PRIMARY KEY NOT NULL,
	`n` text NOT NULL,
	`members` integer NOT NULL
) STRICT;--> statement-breakpoint
INSERT INTO `__new_parent`(`id`, `n`, `members`) SELECT `id`, `n`, `members` FROM `parent`;--> statement-breakpoint
CREATE TABLE `__new_member` (
	`id` integer PRIMARY KEY NOT NULL,
	`pid` integer,
	`role` text,
	FOREIGN KEY (`pid`) REFERENCES `__new_parent`(`id`) ON UPDATE no action ON DELETE no action
) STRICT;--> statement-breakpoint
INSERT INTO `__new_member`(`id`, `pid`, `role`) SELECT `id`, `pid`, `role` FROM `member`;--> statement-breakpoint
DROP TABLE `member`;--> statement-breakpoint
DROP TABLE `parent`;--> statement-breakpoint
ALTER TABLE `__new_parent` RENAME TO `parent`;--> statement-breakpoint
ALTER TABLE `__new_member` RENAME TO `member`;--> statement-breakpoint
CREATE INDEX `member_pid_idx` ON `member` (`pid`);--> statement-breakpoint
CREATE TRIGGER `member_added` AFTER INSERT ON `member` WHEN NEW.`pid` IS NOT NULL BEGIN
  -- The log; the count follows
  INSERT INTO `log` (`line`) SELECT CASE NEW.`role` WHEN 'owner' THEN 'added; owner' ELSE 'added' END;
  UPDATE `parent` SET `members` = `members` + 1 WHERE `id` = NEW.`pid`;
END;
