import { ok } from "@pure-fp-backend/framework"
import { cleanupProcessedRequests } from "@pure-fp-backend/framework/dedup"
import type { Database } from "@pure-fp-backend/framework/db"
import { handler, type Handlers } from "@pure-fp-backend/framework/runtime"
import { CleanupProcessedRequests } from "../../core/maintenance/index.ts"

/** Deletes the request-dedup rows older than the cutoff. Repeating it deletes nothing more, so it needs no dedup of its own. */
export const pgMaintenance = (database: Database): Handlers =>
  handler(CleanupProcessedRequests, async ({ olderThanEpochMillis }) =>
    ok(await cleanupProcessedRequests(database, new Date(olderThanEpochMillis))),
  )
