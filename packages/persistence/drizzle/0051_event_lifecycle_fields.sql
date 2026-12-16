ALTER TABLE "outbox_events" ADD COLUMN "phase" text;
--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "request_id" text;
--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "rule_version" text;
