import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core"

/** Framework-owned: one row per handled request, holding the `Result` it produced (see `dbHandler`). */
export const processedRequests = pgTable("processed_requests", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  requestType: text("request_type").notNull(),
  result: jsonb("result"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
})
