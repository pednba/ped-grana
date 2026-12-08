ALTER TABLE `rule_applications` ADD `reverted_by` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `person_source` text DEFAULT 'default' NOT NULL;