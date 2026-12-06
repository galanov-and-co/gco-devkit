-- gco:object-post-step v1
ALTER TABLE `child` ADD `pid` integer REFERENCES parent(id) ON UPDATE no action ON DELETE set null;
