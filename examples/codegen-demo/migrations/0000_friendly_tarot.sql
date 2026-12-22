CREATE TABLE "articles" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"rating" double precision,
	"scores" integer[] NOT NULL,
	"published_at" timestamp with time zone,
	"version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"tier" text DEFAULT 'standard' NOT NULL,
	"loyalty_points" integer DEFAULT 0 NOT NULL,
	"marketing_opt_in" boolean DEFAULT false NOT NULL,
	"notes" text,
	"tags" text[] NOT NULL,
	"preferences" jsonb,
	"signed_up_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 0 NOT NULL
);
