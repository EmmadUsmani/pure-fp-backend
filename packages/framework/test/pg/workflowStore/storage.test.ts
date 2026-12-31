import { randomBytes } from "node:crypto"
import { and, eq } from "drizzle-orm"
import { describe, expect, it } from "vitest"
import { ok, type HistoryEntry } from "../../../src/core/index.ts"
import { history, dbWorkflowStore, signals } from "../../../src/workflow-store/db/index.ts"
import { query } from "../../../src/db/index.ts"
import { aesGcmCodec } from "../../../src/runtime/index.ts"
import { useWorkflowDatabase } from "../../../src/testing/db.ts"

// What every WorkflowStore must do is in test/contract/workflowStoreContract.ts; this is what only Postgres has.

const database = useWorkflowDatabase()
const newInstance = { id: "wf-1", name: "demo", version: 1, input: { n: 1 } }
const entry = (path: string): HistoryEntry => ({ path, request: { type: "test/Step", payload: path }, result: ok(path) })
const take = { type: "framework/AwaitAny", payload: { signals: ["a"] } }

const rowsOf = (runNumber: number) =>
  database.transaction((tx) =>
    tx.rows(query.select({ path: history.path }).from(history).where(and(eq(history.instanceId, "wf-1"), eq(history.runNumber, runNumber)))),
  )

describe("dbWorkflowStore storage", () => {
  it("leaves each run's history behind under its run number after continueAsNew", async () => {
    const store = dbWorkflowStore(database)
    await store.create(newInstance)
    await store.append("wf-1", entry("0"), 0)
    await store.append("wf-1", entry("1"), 1)
    await store.continueAsNew("wf-1", { input: null, version: 1 })
    await store.append("wf-1", entry("a"), 0)

    expect(await rowsOf(1)).toEqual([{ path: "0" }, { path: "1" }])
    expect(await rowsOf(2)).toEqual([{ path: "a" }])
    expect((await store.load("wf-1"))?.history).toEqual([entry("a")])
  })

  it("deletes the signal row it takes, and only that one", async () => {
    const store = dbWorkflowStore(database)
    await store.create(newInstance)
    await store.deliverSignal("wf-1", "a", 1)
    await store.deliverSignal("wf-1", "a", 2)
    await store.appendSignal("wf-1", take, "0", ["a"], 0)

    expect(await database.transaction((tx) => tx.rows(query.select({ payload: signals.payload }).from(signals)))).toEqual([{ payload: 2 }])
  })

  it("rolls the signal and the entry back together when the append fails", async () => {
    const store = dbWorkflowStore(database)
    await store.create(newInstance)
    await store.deliverSignal("wf-1", "a", 1)
    const unserialisable = { type: "test/Step", payload: 1n } as unknown as typeof take

    await expect(store.appendSignal("wf-1", unserialisable, "0", ["a"], 0)).rejects.toThrow()

    expect(await database.transaction((tx) => tx.rows(query.select().from(signals)))).toHaveLength(1)
    expect((await store.load("wf-1"))?.history).toEqual([])
  })

  it("cannot read what another key sealed", async () => {
    await dbWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).create(newInstance)
    await expect(dbWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).load("wf-1")).rejects.toThrow()
  })

  it("cannot read plaintext through a codec that expects sealed values", async () => {
    await dbWorkflowStore(database).create(newInstance)
    await expect(dbWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).load("wf-1")).rejects.toThrow(TypeError)
  })
})
