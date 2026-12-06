CREATE TABLE `grand` (
	`id` integer PRIMARY KEY NOT NULL,
	`cid` integer,
	FOREIGN KEY (`cid`) REFERENCES `child`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `child_pid_idx` ON `child` (`pid`);