CREATE TABLE `app_keys` (
	`kid` text PRIMARY KEY NOT NULL,
	`private_jwk` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `app_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`account_email` text NOT NULL,
	`account_name` text NOT NULL,
	`account_avatar` text NOT NULL,
	`account_locale` text DEFAULT 'en' NOT NULL,
	`compact_rows` integer DEFAULT false NOT NULL,
	`reduced_motion` integer DEFAULT false NOT NULL,
	`notification_level` text DEFAULT 'important' NOT NULL,
	`administrator` integer DEFAULT false NOT NULL,
	`permissions` text NOT NULL,
	`id_token` text NOT NULL,
	`sid` text NOT NULL,
	`access_token` text NOT NULL,
	`refresh_token` text,
	`access_token_expires_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `app_sessions_expires_at_index` ON `app_sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `app_sessions_sid_index` ON `app_sessions` (`sid`);--> statement-breakpoint
CREATE TABLE `app_sign_in_attempts` (
	`state` text PRIMARY KEY NOT NULL,
	`code_verifier` text NOT NULL,
	`return_path` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `dav_allowed_hosts` (
	`host` text PRIMARY KEY NOT NULL,
	`updated_by` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `dav_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`username` text NOT NULL,
	`password` text NOT NULL,
	`writable` integer NOT NULL,
	`disabled_services` text DEFAULT '[]' NOT NULL,
	`contacts_url` text,
	`calendars_url` text,
	`files_url` text,
	`principal_url` text,
	`auto_schedule` integer NOT NULL,
	`time_zone` text,
	`connected_at` integer NOT NULL,
	`checked_at` integer NOT NULL,
	`problem` text
);
--> statement-breakpoint
CREATE INDEX `dav_connections_account_index` ON `dav_connections` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `dav_connections_server_index` ON `dav_connections` (`account_id`,`kind`,`username`,`principal_url`);--> statement-breakpoint
CREATE TABLE `dav_refs` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`kind` text NOT NULL,
	`href` text NOT NULL,
	`server_id` text,
	FOREIGN KEY (`connection_id`) REFERENCES `dav_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dav_refs_href_index` ON `dav_refs` (`connection_id`,`href`);--> statement-breakpoint
CREATE INDEX `dav_refs_server_index` ON `dav_refs` (`connection_id`,`server_id`);--> statement-breakpoint
CREATE TABLE `dav_trash` (
	`ref_id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`original_href` text NOT NULL,
	`trashed_at` integer NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `dav_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
