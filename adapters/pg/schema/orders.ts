import { integer, jsonb, pgTable, text } from "drizzle-orm/pg-core"

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  status: text("status").notNull(),
  lines: jsonb("lines").notNull(),
  totalCents: integer("total_cents").notNull(),
  holdIds: text("hold_ids").array().notNull(),
  chargeId: text("charge_id"),
  shipmentId: text("shipment_id"),
  cancelReason: text("cancel_reason"),
  cancelledFrom: text("cancelled_from"),
  version: integer("version").notNull().default(0),
})
