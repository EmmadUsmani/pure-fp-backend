-- The framework's tables. Every statement is idempotent: a database created before the framework shipped its own
-- migrations already has these tables (the app's migrations 0000 to 0002 created them), and this adopts them as they are.
CREATE TABLE IF NOT EXISTS "processed_requests" (
	"idempotency_key" text PRIMARY KEY NOT NULL,
	"request_type" text NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"aggregatetype" text NOT NULL,
	"aggregateid" text NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbox_unsent_idx" ON "outbox" USING btree ("created_at") WHERE sent_at IS NULL;
--> statement-breakpoint
-- Wakes the relay: one NOTIFY per INSERT statement, delivered when the inserting transaction commits.
CREATE OR REPLACE FUNCTION notify_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	PERFORM pg_notify('outbox', '');
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER outbox_notify AFTER INSERT ON "outbox" FOR EACH STATEMENT EXECUTE FUNCTION notify_outbox();
--> statement-breakpoint
CREATE SCHEMA IF NOT EXISTS "workflow";
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workflow"."instances" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"version" integer NOT NULL,
	"input" jsonb NOT NULL,
	"status" text NOT NULL,
	"waiting" jsonb,
	"output" jsonb,
	"error" text,
	"parent_id" text,
	"run_number" integer DEFAULT 1 NOT NULL,
	"lease_owner" text,
	"lease_until" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workflow"."history" (
	"instance_id" text NOT NULL,
	"run_number" integer NOT NULL,
	"seq" integer NOT NULL,
	"path" text NOT NULL,
	"request" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "history_instance_id_run_number_seq_pk" PRIMARY KEY("instance_id","run_number","seq"),
	CONSTRAINT "history_instance_id_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "workflow"."instances"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workflow"."signals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"name" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signals_instance_id_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "workflow"."instances"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "workflow"."schedules" (
	"name" text PRIMARY KEY NOT NULL,
	"last_tick" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "instances_status_idx" ON "workflow"."instances" USING btree ("status","updated_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signals_instance_idx" ON "workflow"."signals" USING btree ("instance_id","id");
