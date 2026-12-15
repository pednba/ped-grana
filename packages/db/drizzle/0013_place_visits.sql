CREATE TABLE `place_visits` (
	`id` text PRIMARY KEY NOT NULL,
	`start_time` text NOT NULL,
	`end_time` text NOT NULL,
	`day` text NOT NULL,
	`place_id` text,
	`semantic_type` text,
	`name` text,
	`address` text,
	`lat` real,
	`lng` real,
	`probability` real,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `place_visits_start_place` ON `place_visits` (`start_time`,`place_id`);--> statement-breakpoint
CREATE INDEX `place_visits_day` ON `place_visits` (`day`);