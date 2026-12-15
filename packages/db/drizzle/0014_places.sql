CREATE TABLE `places` (
	`place_id` text PRIMARY KEY NOT NULL,
	`name` text,
	`address` text,
	`kind` text,
	`found` integer NOT NULL,
	`fetched_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
