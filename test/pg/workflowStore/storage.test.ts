import { and, eq } from "drizzle-orm"
import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { pgWorkflowStore } from "../../../adapters/pg/index.ts"
import { history, signals } from "../../../adapters/pg/schema/index.ts"
import { query } from "../../../app/db/index.ts"
import { aesGcmCodec } from "../../../app/runtime/codec.ts"
import { ok } from "../../../core/result.ts"
import type { HistoryEntry } from "../../../core/workflow/index.ts"
import { useWorkflowDatabase } from "./support.ts"

// What every WorkflowStore must do is in test/contract/workflowStoreContract.ts; this is what only Postgres has.

const database = useWorkflowDatabase()
const newInstance = { id: "wf-1", name: "demo", version: 1, input: { n: 1 } }
const entry = (path: string): HistoryEntry => ({ path, request: { type: "test/Step", payload: path }, result: ok(path) })
const take = { type: "framework/AwaitAny", payload: { signals: ["a"] } }

const rowsOf = (runNumber: number) =>
  database.transaction((tx) =>
    tx.rows(query.select({ path: history.path }).from(history).where(and(eq(history.instanceId, "wf-1"), eq(history.runNumber, runNumber)))),
  )

describe("pgWorkflowStore storage", () => {
  it("leaves each run's history behind under its run number after continueAsNew", async () => {
    const store = pgWorkflowStore(database)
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
    const store = pgWorkflowStore(database)
    await store.create(newInstance)
    await store.deliverSignal("wf-1", "a", 1)
    await store.deliverSignal("wf-1", "a", 2)
    await store.appendSignal("wf-1", take, "0", ["a"], 0)

    expect(await database.transaction((tx) => tx.rows(query.select({ payload: signals.payload }).from(signals)))).toEqual([{ payload: 2 }])
  })

  it("rolls the signal and the entry back together when the append fails", async () => {
    const store = pgWorkflowStore(database)
    await store.create(newInstance)
    await store.deliverSignal("wf-1", "a", 1)
    const unserialisable = { type: "test/Step", payload: 1n } as unknown as typeof take

    await expect(store.appendSignal("wf-1", unserialisable, "0", ["a"], 0)).rejects.toThrow()

    expect(await database.transaction((tx) => tx.rows(query.select().from(signals)))).toHaveLength(1)
    expect((await store.load("wf-1"))?.history).toEqual([])
  })

  it("cannot read what another key sealed", async () => {
    await pgWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).create(newInstance)
    await expect(pgWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).load("wf-1")).rejects.toThrow()
  })

  it("cannot read plaintext through a codec that expects sealed values", async () => {
    await pgWorkflowStore(database).create(newInstance)
    await expect(pgWorkflowStore(database, { codec: aesGcmCodec(randomBytes(32)) }).load("wf-1")).rejects.toThrow(TypeError)
  })
})
