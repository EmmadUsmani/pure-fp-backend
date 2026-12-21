import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"

/** Debezium outbox layout: the relay reads rows with `sent_at IS NULL`. */
export const outbox = pgTable(
  "outbox",
  {
    id: uuid("id").primaryKey(),
    aggregatetype: text("aggregatetype").notNull(),
    aggregateid: text("aggregateid").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (table) => [index("outbox_unsent_idx").on(table.createdAt).where(sql`sent_at IS NULL`)],
)
