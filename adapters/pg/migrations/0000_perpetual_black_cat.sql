CREATE TABLE "orders" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"lines" jsonb NOT NULL,
	"total_cents" integer NOT NULL,
	"hold_ids" text[] NOT NULL,
	"charge_id" text,
	"shipment_id" text,
	"cancel_reason" text,
	"cancelled_from" text,
	"version" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_holds" (
	"sku" text NOT NULL,
	"hold_id" text NOT NULL,
	"order_id" text NOT NULL,
	"quantity" integer NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "stock_holds_sku_hold_id_pk" PRIMARY KEY("sku","hold_id")
);
--> statement-breakpoint
CREATE TABLE "stock_items" (
	"sku" text PRIMARY KEY NOT NULL,
	"on_hand" integer NOT NULL,
	"version" integer DEFAULT 0 NOT NULL
);