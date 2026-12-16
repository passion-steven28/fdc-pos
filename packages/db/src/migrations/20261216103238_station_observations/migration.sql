CREATE TABLE `station_alarm` (
	`station` text NOT NULL,
	`device` text NOT NULL,
	`number` text NOT NULL,
	`message` text NOT NULL,
	CONSTRAINT `station_alarm_pk` PRIMARY KEY(`station`, `device`, `number`)
);
--> statement-breakpoint
ALTER TABLE `authorisation_intent` ADD `observedAt` integer;--> statement-breakpoint
ALTER TABLE `authorisation_intent` ADD `estimated` integer;