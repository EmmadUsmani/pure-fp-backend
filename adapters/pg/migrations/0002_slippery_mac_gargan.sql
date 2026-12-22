CREATE SCHEMA "workflow";
--> statement-breakpoint
CREATE TABLE "workflow"."history" (
	"instance_id" text NOT NULL,
	"run_number" integer NOT NULL,
	"seq" integer NOT NULL,
	"path" text NOT NULL,
	"request" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	CONSTRAINT "history_instance_id_run_number_seq_pk" PRIMARY KEY("instance_id","run_number","seq")
);
--> statement-breakpoint
CREATE TABLE "workflow"."instances" (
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
CREATE TABLE "workflow"."schedules" (
	"name" text PRIMARY KEY NOT NULL,
	"last_tick" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workflow"."signals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"instance_id" text NOT NULL,
	"name" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workflow"."history" ADD CONSTRAINT "history_instance_id_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "workflow"."instances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workflow"."signals" ADD CONSTRAINT "signals_instance_id_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "workflow"."instances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instances_status_idx" ON "workflow"."instances" USING btree ("status","updated_at");--> statement-breakpoint
CREATE INDEX "signals_instance_idx" ON "workflow"."signals" USING btree ("instance_id","id");