CREATE TABLE `constraints` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`start` text,
	`end` text,
	`recurrence` text,
	`confidence` real NOT NULL,
	`confirmed` integer DEFAULT false NOT NULL,
	`source_message_id` text,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	`asked_at` text
);
--> statement-breakpoint
CREATE INDEX `constraints_group_user` ON `constraints` (`group_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`group_id` text,
	`type` text NOT NULL,
	`ts` text NOT NULL,
	`payload_json` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `groups` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text,
	`tz` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`settings_json` text NOT NULL,
	`msg_count` integer DEFAULT 0 NOT NULL,
	`last_intent_prompt_at` text,
	`last_deeplink_prompt_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `members` (
	`group_id` text NOT NULL,
	`user_id` text NOT NULL,
	`display_name` text NOT NULL,
	`username` text,
	`opted_out` integer DEFAULT false NOT NULL,
	`removed` integer DEFAULT false NOT NULL,
	`last_seen` text NOT NULL,
	PRIMARY KEY(`group_id`, `user_id`)
);
--> statement-breakpoint
CREATE TABLE `plans` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`organizer_id` text NOT NULL,
	`request_json` text NOT NULL,
	`status` text NOT NULL,
	`round` integer DEFAULT 1 NOT NULL,
	`deadline` text NOT NULL,
	`created_at` text NOT NULL,
	`round_started_at` text NOT NULL,
	`vote_msg_ref` text,
	`locked_slot_id` integer,
	`intent_msg_count` integer DEFAULT 0 NOT NULL,
	`flags_json` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `slots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`plan_id` text NOT NULL,
	`round` integer NOT NULL,
	`idx` integer NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`score` real NOT NULL,
	`label` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `votes` (
	`slot_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`slot_id`, `user_id`)
);
