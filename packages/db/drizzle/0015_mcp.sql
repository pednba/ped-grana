CREATE TABLE `mcp_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`scope` text NOT NULL,
	`access_hash` text NOT NULL,
	`access_expires_at` text NOT NULL,
	`refresh_hash` text NOT NULL,
	`prev_refresh_hash` text,
	`rotated_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grants_access_hash_unique` ON `mcp_grants` (`access_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_grants_refresh_hash_unique` ON `mcp_grants` (`refresh_hash`);