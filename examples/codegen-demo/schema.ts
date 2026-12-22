import { boolean, doublePrecision, integer, jsonb, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core"

/** A text key, an enum, a nullable column, an array, a JSON column and a timestamp: the codegen tests regenerate `customer/` from it. */
export const customers = pgTable("customers", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull(),
  tier: text("tier", { enum: ["standard", "gold"] }).notNull().default("standard"),
  loyaltyPoints: integer("loyalty_points").notNull().default(0),
  marketingOptIn: boolean("marketing_opt_in").notNull().default(false),
  notes: text("notes"),
  tags: text("tags").array().notNull(),
  preferences: jsonb("preferences"),
  signedUpAt: timestamp("signed_up_at", { withTimezone: true }).notNull(),
  version: integer("version").notNull().default(0),
})

/** A database-assigned numeric key, a float, a nullable timestamp and an array of numbers: `article/` is generated from it. */
export const articles = pgTable("articles", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  rating: doublePrecision("rating"),
  scores: integer("scores").array().notNull(),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  version: integer("version").notNull().default(0),
})
