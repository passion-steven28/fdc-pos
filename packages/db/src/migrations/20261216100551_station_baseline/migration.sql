-- The starter may already have the four auth tables from db:push.
CREATE TABLE IF NOT EXISTS `account` (
	`id` text PRIMARY KEY,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT `fk_account_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `session` (
	`id` text PRIMARY KEY,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL UNIQUE,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	CONSTRAINT `fk_session_user_id_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `user` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`email` text NOT NULL UNIQUE,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `verification` (
	`id` text PRIMARY KEY,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `station_activity` (
	`id` text PRIMARY KEY,
	`station` text NOT NULL,
	`time` integer NOT NULL,
	`actor` text NOT NULL,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`outcome` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `authorisation_intent` (
	`id` text PRIMARY KEY,
	`station` text NOT NULL,
	`token` text NOT NULL,
	`pumpId` text NOT NULL,
	`pumpNo` text NOT NULL,
	`nozzle` text NOT NULL,
	`productId` text NOT NULL,
	`product` text NOT NULL,
	`mode` text NOT NULL,
	`currency` text NOT NULL,
	`requestedAt` integer NOT NULL,
	`status` text DEFAULT 'open' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fuel_sale` (
	`id` text PRIMARY KEY,
	`sequence` text NOT NULL,
	`volumeMl` integer NOT NULL,
	`priceMilli` integer NOT NULL,
	`amountMinor` integer NOT NULL,
	`observedAt` integer NOT NULL,
	`estimated` integer NOT NULL,
	`day` text NOT NULL,
	`cleared` integer DEFAULT false NOT NULL,
	CONSTRAINT `fk_fuel_sale_id_authorisation_intent_id_fk` FOREIGN KEY (`id`) REFERENCES `authorisation_intent`(`id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `account_userId_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `session_userId_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `verification_identifier_idx` ON `verification` (`identifier`);--> statement-breakpoint
CREATE INDEX `activity_time` ON `station_activity` (`station`,`time`);--> statement-breakpoint
CREATE UNIQUE INDEX `intent_token` ON `authorisation_intent` (`station`,`token`);--> statement-breakpoint
CREATE INDEX `open_intents` ON `authorisation_intent` (`station`,`status`,`pumpId`);--> statement-breakpoint
CREATE INDEX `sale_day` ON `fuel_sale` (`day`,`observedAt`);--> statement-breakpoint
CREATE INDEX `sale_time` ON `fuel_sale` (`observedAt`);
