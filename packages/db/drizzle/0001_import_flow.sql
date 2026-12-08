ALTER TABLE `review_queue` ADD `statement_id` text REFERENCES statements(id);--> statement-breakpoint
ALTER TABLE `review_queue` ADD `account_id` text REFERENCES accounts(id);--> statement-breakpoint
ALTER TABLE `review_queue` ADD `import_batch_id` text REFERENCES import_batches(id);--> statement-breakpoint
ALTER TABLE `review_queue` ADD `detail_json` text;--> statement-breakpoint
ALTER TABLE `transactions` ADD `import_batch_id` text REFERENCES import_batches(id);--> statement-breakpoint
CREATE INDEX `transactions_import_batch` ON `transactions` (`import_batch_id`);