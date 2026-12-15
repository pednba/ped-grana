CREATE TABLE `bank_positions` (
	`id` text PRIMARY KEY NOT NULL,
	`institution` text NOT NULL,
	`as_of_date` text NOT NULL,
	`total_cents` integer NOT NULL,
	`payload_json` text NOT NULL,
	`import_batch_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `bank_positions_date` ON `bank_positions` (`institution`,`as_of_date`);--> statement-breakpoint
ALTER TABLE `accounts` ADD `bank_products_json` text;