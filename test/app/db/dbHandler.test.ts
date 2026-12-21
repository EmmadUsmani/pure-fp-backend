import { describe, expect, it } from "vitest"
import { dbHandler, processedRequests, query, type Database, type Tx } from "../../../app/db/index.ts"
import type { HandlerContext } from "../../../app/runtime/index.ts"
import type { IdempotencyKey } from "../../../core/brand.ts"
import { ok, type Result } from "../../../core/result.ts"
import { defineRequest } from "../../../core/workflow/index.ts"

const Ping = defineRequest<{ readonly n: number }, never, number>()("DbHandlerUnitPing")

const context: HandlerContext = {
  workflowId: "wf",
  path: "0",
  idempotencyKey: "key-1" as IdempotencyKey,
  signal: new AbortController().signal,
}

/** A database whose one transaction runs `work` against a Tx that answers `rowsByCall` in order. */
const fakeDatabase = (rowsByCall: readonly (readonly unknown[])[]) => {
  const statements: string[] = []
  const pending = [...rowsByCall]
  const tx: Tx = {
    rows: async (builder) => {
      statements.push(builder.toSQL().sql)
      return (pending.shift() ?? []) as never
    },
    execute: async (builder) => {
      statements.push(builder.toSQL().sql)
      return 1
    },
  }
  const database: Database = {
    transaction: (work) => work(tx),
    migrate: async () => {},
    close: async () => {},
  }
  return { database, statements }
}

const call = (handlers: ReturnType<typeof dbHandler>, n: number) =>
  (handlers[Ping.type] as unknown as (payload: { n: number }, context: HandlerContext) => Promise<Result<never, number>>)(
    { n },
    context,
  )

describe("dbHandler (no database)", () => {
  it("claims the key, runs, then stores the result on the claimed row", async () => {
    const { database, statements } = fakeDatabase([[{ key: "key-1" }]])
    const handlers = dbHandler(Ping, database, async ({ n }) => ok(n + 1))

    expect(await call(handlers, 1)).toEqual(ok(2))
    expect(statements).toHaveLength(2)
    expect(statements[0]).toMatch(/^insert into "processed_requests".* on conflict do nothing returning/)
    expect(statements[1]).toMatch(/^update "processed_requests" set "result" = \$1 where/)
  })

  it("returns the stored result without running when the key was already claimed", async () => {
    const { database } = fakeDatabase([[], [{ result: { ok: true, value: 41 } }]])
    let runs = 0
    const handlers = dbHandler(Ping, database, async () => ok(++runs))

    expect(await call(handlers, 1)).toEqual(ok(41))
    expect(runs).toBe(0)
  })

  it("fails loudly when a claimed row holds no result", async () => {
    const { database } = fakeDatabase([[], [{ result: null }]])
    const handlers = dbHandler(Ping, database, async () => ok(1))

    await expect(call(handlers, 1)).rejects.toThrow("processed_requests row key-1 holds no Result")
  })
})

describe("query", () => {
  it("builds SQL but refuses to execute, so a stray `await` fails loudly", async () => {
    expect(query.delete(processedRequests).toSQL().sql).toBe('delete from "processed_requests"')
    await expect(query.delete(processedRequests)).rejects.toThrow("Failed query: delete from")
  })
})
