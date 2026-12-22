import { drizzle } from "drizzle-orm/pg-proxy"

/**
 * Connection-less Drizzle instance: it only builds queries. The driver callback must never run;
 * every query is compiled with `toSQL()` and executed through `Tx`. (`QueryBuilder` is not enough:
 * it has no insert, update or delete.) Never `await` a builder: builders are thenables, and awaiting
 * one would call the callback below.
 */
export const query = drizzle(async () => {
  throw new Error("Drizzle must not execute queries; pass the builder to a Tx")
})
