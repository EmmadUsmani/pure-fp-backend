import type { Query } from "drizzle-orm"

/** Any Drizzle builder that compiles to SQL; `rows` also needs its result type (`_.result`). */
export type DrizzleStatement = { toSQL(): Query }
export type DrizzleQuery<R> = DrizzleStatement & { readonly _: { readonly result: readonly R[] } }
