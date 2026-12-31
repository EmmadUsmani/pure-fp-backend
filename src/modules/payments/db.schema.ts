import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core"

/** What the fake payment provider remembers of each capture; `idempotency_key` is the framework's step key. */
export const paymentCharges = pgTable(
  "payment_charges",
  {
    chargeId: text("charge_id").primaryKey(),
    authorizationId: text("authorization_id").notNull(),
    orderId: text("order_id").notNull(),
    amountCents: integer("amount_cents").notNull(),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
  },
  (table) => [index("payment_charges_authorization_idx").on(table.authorizationId)],
)

/** Authorizations the provider was told to void: capturing one is declined from then on. */
export const paymentVoids = pgTable("payment_voids", {
  authorizationId: text("authorization_id").primaryKey(),
  voidedAt: timestamp("voided_at", { withTimezone: true }).notNull().defaultNow(),
})
