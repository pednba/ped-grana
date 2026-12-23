CREATE TABLE `investment_returns` (
	`id` text PRIMARY KEY NOT NULL,
	`institution` text NOT NULL,
	`month` text NOT NULL,
	`effective_pct` real,
	`adjusted_pct` real,
	`cdi_pct` real,
	`dollar_pct` real,
	`ibovespa_pct` real,
	`inflation_pct` real,
	`savings_pct` real,
	`yield_cents` integer,
	`gross_cents` integer,
	`net_cents` integer,
	`partial_until` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`version` integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_returns_month` ON `investment_returns` (`institution`,`month`);