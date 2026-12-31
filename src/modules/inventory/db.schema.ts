import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core"

export const stockItems = pgTable("stock_items", {
  sku: text("sku").primaryKey(),
  onHand: integer("on_hand").notNull(),
  version: integer("version").notNull().default(0),
})

export const stockHolds = pgTable(
  "stock_holds",
  {
    sku: text("sku").notNull(),
    holdId: text("hold_id").notNull(),
    orderId: text("order_id").notNull(),
    quantity: integer("quantity").notNull(),
    state: text("state", { enum: ["active", "released", "committed"] }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.sku, table.holdId] })],
)
