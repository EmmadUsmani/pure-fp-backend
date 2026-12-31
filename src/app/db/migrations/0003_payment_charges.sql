CREATE TABLE "payment_charges" (
	"charge_id" text PRIMARY KEY NOT NULL,
	"authorization_id" text NOT NULL,
	"order_id" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"refunded_at" timestamp with time zone,
	"idempotency_key" text NOT NULL,
	CONSTRAINT "payment_charges_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "payment_voids" (
	"authorization_id" text PRIMARY KEY NOT NULL,
	"voided_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "payment_charges_authorization_idx" ON "payment_charges" USING btree ("authorization_id");