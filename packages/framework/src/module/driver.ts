import type { Database } from "../db/database.ts"

/** What a backend keeps its data in: this process's memory, or databases the caller opened and will close. */
export type Driver =
  | { readonly kind: "memory" }
  | { readonly kind: "db"; readonly database: Database; readonly workflowDatabase?: Database }

/** Everything lives in this process and is gone when it exits. */
export const memoryDriver = (): Driver => ({ kind: "memory" })

/** The application's data in `database`; the workflows in `workflowDatabase`, or in `database` when it is left out. */
export const dbDriver = (options: { readonly database: Database; readonly workflowDatabase?: Database }): Driver => ({
  kind: "db",
  ...options,
})
