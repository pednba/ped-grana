ALTER TABLE `transactions` ADD `split_parent_id` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `split_total_cents` integer;--> statement-breakpoint
CREATE INDEX `transactions_split_parent` ON `transactions` (`split_parent_id`);