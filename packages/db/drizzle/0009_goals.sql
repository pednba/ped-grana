CREATE TABLE `goal_cycles` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`cycle` text NOT NULL,
	`target_cents` integer NOT NULL,
	`original_cents` integer,
	`adjusted_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `goal_cycles_goal_cycle` ON `goal_cycles` (`goal_id`,`cycle`);--> statement-breakpoint
CREATE TABLE `goal_suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`cycle` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`goal_id` text,
	`payload_json` text NOT NULL,
	`title` text NOT NULL,
	`detail` text,
	`source` text DEFAULT 'heuristic' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `goal_suggestions_cycle_key` ON `goal_suggestions` (`cycle`,`key`);--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`category_ids_json` text DEFAULT '[]' NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`source` text DEFAULT 'user' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
