import { stepKey, type RequestDefinition } from "@pure-fp-backend/framework"
import { describe, expect, it } from "vitest"
import { processedRequests } from "@pure-fp-backend/framework/dedup"
import { query } from "@pure-fp-backend/framework/db"
import type { Handler, HandlerContext } from "@pure-fp-backend/framework/runtime"
import { useAppDatabase } from "../../app/testkit/appDatabase.fixtures.ts"
import { pgPaymentProvider } from "../payments/index.ts"
import { VoidAuthorization } from "../payments/index.pure.ts"
import { pgMaintenance } from "./db.ts"
import { CleanupProcessedRequests } from "./requests.pure.ts"

const database = useAppDatabase()
const provider = pgPaymentProvider(database)

const contextAt = (path: string): HandlerContext => ({
  workflowId: "wf",
  path,
  idempotencyKey: stepKey("wf", path),
  signal: new AbortController().signal,
})

const call = <Type extends string, Payload, E, A>(
  handlers: Record<string, unknown>,
  definition: RequestDefinition<Type, Payload, E, A>,
  payload: Payload,
  path = "0",
) => (handlers[definition.type] as Handler<Payload, E, A>)(payload, contextAt(path))

describe("pgMaintenance", () => {
  const handlers = pgMaintenance(database)

  it("deletes the dedup rows created before the cutoff and reports how many", async () => {
    await call(provider, VoidAuthorization, { authorizationId: "auth-1" })
    const cutoff = Date.now() + 60_000
    expect(await call(handlers, CleanupProcessedRequests, { olderThanEpochMillis: Date.now() - 60_000 })).toEqual({ ok: true, value: 0 })
    expect(await call(handlers, CleanupProcessedRequests, { olderThanEpochMillis: cutoff })).toEqual({ ok: true, value: 1 })
    expect(await database.transaction((tx) => tx.rows(query.select().from(processedRequests)))).toEqual([])
  })
})

