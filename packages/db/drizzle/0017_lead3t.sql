CREATE TABLE `lead3t_items` (
	`transaction_id` text PRIMARY KEY NOT NULL,
	`released_at` text,
	`payload_json` text,
	`resend` integer DEFAULT false NOT NULL,
	`sent_at` text
);
--> statement-breakpoint
CREATE TABLE `lead3t_log` (
	`id` text PRIMARY KEY NOT NULL,
	`at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`created` integer NOT NULL,
	`updated` integer NOT NULL,
	`removed` integer NOT NULL,
	`first` integer DEFAULT false NOT NULL,
	`queued_since` text
);
