import { doublePrecision, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core"

/** A database-assigned numeric key, a float, a nullable timestamp and an array of numbers: the files beside it are generated from it. */
export const articles = pgTable("articles", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  rating: doublePrecision("rating"),
  scores: integer("scores").array().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  version: integer("version").notNull().default(0),
})
